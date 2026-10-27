import { Health, safePathCharacters } from "@remote-opencode/contracts";
import { Context, Effect, Layer, Redacted, Result, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { AccessJwt, AccessKeys } from "./access-jwt.ts";
import { BrainRelay, GatewayError } from "./brain-relay.ts";
import { ConfigRecovery } from "./config-recovery.ts";
import { SpriteExec } from "./sprites-exec.ts";
import { Sprites } from "@remote-opencode/sprites";

/** The bindings workerd passes to this invocation's `fetch`; provided per request. */
export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("@remote-opencode/WorkerEnv") {}

const noStore = { "Cache-Control": "no-store" } as const;

const failure = (status: number, text: string) =>
  Effect.succeed(HttpServerResponse.text(text, { status, headers: noStore }));

/** The one mapping from authentication and gateway failures to non-cacheable responses. */
const respondToFailures = Effect.catchTags({
  Unauthorized: () => failure(401, "Unauthorized"),
  AuthUnconfigured: () => failure(503, "Authentication unavailable"),
  GatewayError: ({ status }: GatewayError) =>
    failure(status, status === 404 ? "Not found" : "Request unavailable"),
});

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

  const auth = yield* AccessJwt.pipe(Effect.provide(layer));
  yield* auth.verify(request.headers["cf-access-jwt-assertion"] ?? "");
});

const healthRoute = HttpRouter.route("GET", "/api/healthz", (request) =>
  Effect.gen(function* () {
    if (new URL(request.originalUrl, "http://worker.invalid").pathname !== "/api/healthz")
      return yield* new GatewayError({ status: 404 });
    yield* verifyJwt(request);

    return yield* HttpServerResponse.schemaJson(Health)(
      { service: "worker", status: "ok" },
      { headers: noStore },
    );
  }).pipe(respondToFailures),
);

const relayRequest = Effect.fn("Worker.relay")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const path = new URL(request.originalUrl, "http://worker.invalid").pathname;

  if (!path.startsWith("/api/oc/") && !path.startsWith("/api/brain/"))
    return yield* new GatewayError({ status: 404 });
  yield* verifyJwt(request);
  const env = yield* WorkerEnv;

  if (!env.BRAIN_ORIGIN || !env.BRAIN_SPRITE_TOKEN || !env.BRAIN_PASSWORD)
    return yield* new GatewayError({ status: 503 });
  const web = yield* HttpServerRequest.toWeb(request);

  const relay = yield* BrainRelay.pipe(
    Effect.provide(
      BrainRelay.layer({
        origin: env.BRAIN_ORIGIN,
        token: Redacted.make(env.BRAIN_SPRITE_TOKEN),
        password: Redacted.make(env.BRAIN_PASSWORD),
      }),
    ),
  );

  const response = yield* relay.relay(web);

  return HttpServerResponse.raw(response, { status: response.status });
}, respondToFailures);

const relayRoute = HttpRouter.route("*", "/api/oc/*", relayRequest);
const brainRpcRoute = HttpRouter.route("*", "/api/brain/*", relayRequest);

const recoveryRoute = HttpRouter.route("*", "/api/recovery/config", (request) =>
  Effect.gen(function* () {
    const url = new URL(request.originalUrl, "http://worker.invalid");

    if (url.pathname !== "/api/recovery/config" || url.search || request.method !== "POST")
      return yield* new GatewayError({ status: 404 });
    yield* verifyJwt(request);
    const origin = request.headers.origin;

    if (
      (origin && origin !== url.origin) ||
      (!origin && request.headers["x-requested-with"] !== "XMLHttpRequest")
    )
      return yield* new GatewayError({ status: 403 });
    const web = yield* HttpServerRequest.toWeb(request);

    if (web.body) {
      yield* Stream.fromReadableStream({
        evaluate: () => web.body!,
        onError: () => new GatewayError({ status: 400 }),
      }).pipe(
        Stream.runForEach((chunk) =>
          chunk.byteLength ? Effect.fail(new GatewayError({ status: 400 })) : Effect.void,
        ),
        Effect.timeout("10 seconds"),
        Effect.mapError(() => new GatewayError({ status: 400 })),
      );
    }

    const env = yield* WorkerEnv;

    if (!env.BRAIN_SPRITE_NAME || !env.BRAIN_SPRITE_TOKEN || !env.BRAIN_ORIGIN)
      return yield* new GatewayError({ status: 503 });

    const credential = { prefix: "brain-", token: Redacted.make(env.BRAIN_SPRITE_TOKEN) } as const;

    const recovery = yield* ConfigRecovery.pipe(
      Effect.provide(
        ConfigRecovery.layer(env.BRAIN_SPRITE_NAME, env.BRAIN_ORIGIN, credential).pipe(
          Layer.provide(Layer.merge(SpriteExec.layer, Sprites.layer(credential))),
        ),
      ),
    );

    const result = yield* Effect.result(recovery.restore);

    if (Result.isFailure(result))
      return HttpServerResponse.text(
        "Recovery failed; Brain Service may be stopped or its state unknown. Inspect locally before retrying.",
        { status: 502, headers: noStore },
      );

    return HttpServerResponse.text('{"ok":true}', {
      headers: { ...noStore, "Content-Type": "application/json" },
    });
  }).pipe(respondToFailures),
);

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
      headers: { Location: destination, ...noStore },
    });
  }).pipe(respondToFailures),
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
      return HttpServerResponse.text("Not found", { status: 404, headers: noStore });

    const env = yield* WorkerEnv;
    const webRequest = yield* HttpServerRequest.toWeb(request);
    const response = yield* Effect.tryPromise(() => env.ASSETS.fetch(webRequest));

    return HttpServerResponse.raw(response, { status: response.status });
  }),
);

/**
 * Built once per isolate. `env` only arrives with each invocation, so routes read it from
 * `WorkerEnv`, which the adapter below provides as the request's context. Only public Access
 * keys outlive a request; assertions and authorization decisions never do. Exact path matching
 * keeps `/api/healthz` from also answering `/API/healthz/`.
 */
export const { handler } = HttpRouter.toWebHandler(
  HttpRouter.addAll([
    healthRoute,
    relayRoute,
    brainRpcRoute,
    recoveryRoute,
    loginRoute,
    fallbackRoute,
  ]).pipe(
    // Built with the handler, so Access public keys are reused across this isolate's requests.
    Layer.provideMerge(AccessKeys.layer),
  ),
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
