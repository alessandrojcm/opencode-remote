import { Health } from "@remote-opencode/contracts";
import { Context, Effect, Redacted } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { AccessJwt } from "./access-jwt.ts";
import { BrainRelay, GatewayError } from "./brain-relay.ts";
import { safePathCharacters } from "./gateway-policy.ts";

/** The bindings workerd passes to this invocation's `fetch`; provided per request. */
export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("@remote-opencode/WorkerEnv") {}

/** Selects production verification unless an explicitly local, loopback request uses the test key. */
const verifyJwt = Effect.fn("Worker.verifyJwt")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const env = yield* WorkerEnv;
  const host = new URL(request.originalUrl, "http://localhost").hostname;
  const local = env.GATEWAY_MODE === "local" && ["localhost", "127.0.0.1", "[::1]"].includes(host);

  const layer = local
    ? AccessJwt.layerLocal(
        env.LOCAL_JWT_ISSUER ?? "",
        env.LOCAL_JWT_AUDIENCE ?? "",
        env.LOCAL_JWT_JWKS ?? "",
      )
    : AccessJwt.layer(env.ACCESS_TEAM_DOMAIN ?? "", env.ACCESS_AUDIENCE ?? "");

  yield* Effect.gen(function* () {
    const auth = yield* AccessJwt;
    yield* auth.verify(request.headers["cf-access-jwt-assertion"] ?? "");
  }).pipe(Effect.provide(layer));
});

const healthRoute = HttpRouter.route("GET", "/api/healthz", (request) =>
  Effect.gen(function* () {
    if (new URL(request.originalUrl, "http://worker.invalid").pathname !== "/api/healthz")
      return yield* new GatewayError({ status: 404 });
    yield* verifyJwt(request);

    return yield* HttpServerResponse.schemaJson(Health)(
      { service: "worker", status: "ok" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }).pipe(
    Effect.catchTags({
      AuthUnconfigured: () =>
        Effect.succeed(
          HttpServerResponse.text("Authentication unavailable", {
            status: 503,
            headers: { "Cache-Control": "no-store" },
          }),
        ),
      Unauthorized: () =>
        Effect.succeed(
          HttpServerResponse.text("Unauthorized", {
            status: 401,
            headers: { "Cache-Control": "no-store" },
          }),
        ),
      GatewayError: ({ status }) =>
        Effect.succeed(
          HttpServerResponse.text("Not found", {
            status,
            headers: { "Cache-Control": "no-store" },
          }),
        ),
    }),
  ),
);

const relayRequest = Effect.fn("Worker.relay")(
  function* (request: HttpServerRequest.HttpServerRequest) {
    const path = new URL(request.originalUrl, "http://worker.invalid").pathname;

    if (!path.startsWith("/api/oc/") && !path.startsWith("/api/brain/"))
      return HttpServerResponse.text("Not found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    yield* verifyJwt(request);
    const env = yield* WorkerEnv;

    if (!env.BRAIN_ORIGIN || !env.BRAIN_SPRITE_TOKEN || !env.BRAIN_PASSWORD)
      return HttpServerResponse.text("Brain unavailable", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    const web = yield* HttpServerRequest.toWeb(request);

    const response = yield* Effect.gen(function* () {
      const relay = yield* BrainRelay;

      return yield* relay.relay(web);
    }).pipe(
      Effect.provide(
        BrainRelay.layer({
          origin: env.BRAIN_ORIGIN,
          token: Redacted.make(env.BRAIN_SPRITE_TOKEN),
          password: Redacted.make(env.BRAIN_PASSWORD),
        }),
      ),
    );

    return HttpServerResponse.raw(response, { status: response.status });
  },
  Effect.catchTags({
    Unauthorized: () =>
      Effect.succeed(
        HttpServerResponse.text("Unauthorized", {
          status: 401,
          headers: { "Cache-Control": "no-store" },
        }),
      ),
    AuthUnconfigured: () =>
      Effect.succeed(
        HttpServerResponse.text("Authentication unavailable", {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        }),
      ),
    GatewayError: ({ status }) =>
      Effect.succeed(
        HttpServerResponse.text("Request unavailable", {
          status,
          headers: { "Cache-Control": "no-store" },
        }),
      ),
  }),
);

const relayRoute = HttpRouter.route("*", "/api/oc/*", relayRequest);
const brainRpcRoute = HttpRouter.route("*", "/api/brain/*", relayRequest);

const loginRoute = HttpRouter.route("GET", "/auth/login", (request) =>
  Effect.gen(function* () {
    yield* verifyJwt(request);

    const target =
      new URL(request.url, "http://worker.invalid").searchParams.get("returnTo") ?? "/";

    const destination =
      target.startsWith("/") &&
      !target.startsWith("//") &&
      safePathCharacters(target) &&
      !target.includes(" ") &&
      !reserved(target.split(/[?#]/)[0]!)
        ? target
        : "/";

    return HttpServerResponse.empty({
      status: 303,
      headers: { Location: destination, "Cache-Control": "no-store" },
    });
  }).pipe(
    Effect.catchTags({
      Unauthorized: () =>
        Effect.succeed(
          HttpServerResponse.text("Unauthorized", {
            status: 401,
            headers: { "Cache-Control": "no-store" },
          }),
        ),
      AuthUnconfigured: () =>
        Effect.succeed(
          HttpServerResponse.text("Authentication unavailable", {
            status: 503,
            headers: { "Cache-Control": "no-store" },
          }),
        ),
    }),
  ),
);

/** Reserved namespaces never fall back to a cacheable public shell. */
const reserved = (path: string) =>
  /^\/(api|auth|oauth)(\/|$)/i.test(
    path.replaceAll(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
  );

/**
 * Reserved prefixes are 404; everything else is the SvelteKit shell and its assets, including
 * SPA deep links. One route checks the prefix because the router's `/api/*` also matches `/api`.
 */
const fallbackRoute = HttpRouter.route("*", "*", (request) =>
  Effect.gen(function* () {
    const path = new URL(request.url, "http://worker.invalid").pathname;

    if (reserved(path))
      return HttpServerResponse.text("Not found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });

    const env = yield* WorkerEnv;
    const webRequest = yield* HttpServerRequest.toWeb(request);
    const response = yield* Effect.tryPromise(() => env.ASSETS.fetch(webRequest));

    return HttpServerResponse.raw(response, { status: response.status });
  }),
);

/**
 * Built once per isolate. `env` only arrives with each invocation, so routes read it from
 * `WorkerEnv`, which the adapter below provides as the request's context. Exact path matching
 * keeps `/api/healthz` from also answering `/API/healthz/`.
 */
export const { handler } = HttpRouter.toWebHandler(
  HttpRouter.addAll([healthRoute, relayRoute, brainRpcRoute, loginRoute, fallbackRoute]),
  {
    disableLogger: true,
    routerConfig: {
      caseSensitive: true,
      ignoreTrailingSlash: false,
      ignoreDuplicateSlashes: false,
    },
  },
);

// effect-boundary: the Workers fetch export
export default {
  fetch: (request, env) => handler(request, Context.make(WorkerEnv, env)),
} satisfies ExportedHandler<Env>;
