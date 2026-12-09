import { Health } from "@remote-opencode/contracts";
import { Context, Effect, Layer, Option, Redacted, Result, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { AccessJwt, AccessKeys } from "./access-jwt.ts";
import {
  BrainRelay,
  CredentialRejected,
  GatewayError,
  OpenCodeUnauthorized,
} from "./brain-relay.ts";
import { ConfigRecovery } from "./config-recovery.ts";
import { openCodeSecret } from "./opencode-credential.ts";
import { SpriteExec } from "./sprites-exec.ts";
import { Sprites } from "@remote-opencode/sprites";

/** The bindings workerd passes to this invocation's `fetch`; provided per request. */
export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("@remote-opencode/WorkerEnv") {}

const noStore = { "Cache-Control": "no-store" } as const;

const failure = (status: number, text: string) =>
  Effect.succeed(HttpServerResponse.text(text, { status, headers: noStore }));

const gatewayMessages = new Map([
  [404, "Not found"],
  [502, "Brain unavailable"],
]);

/** The one mapping from authentication and relay failures to non-cacheable responses. */
const respondToFailures = Effect.catchTags({
  Unauthorized: () => failure(401, "Unauthorized"),
  AuthUnconfigured: () => failure(503, "Authentication unavailable"),
  CredentialRejected: () =>
    HttpServerResponse.schemaJson(OpenCodeUnauthorized)(
      OpenCodeUnauthorized.make({ message: "Authentication required" }),
      { status: 401, headers: noStore },
    ).pipe(Effect.orDie),
  GatewayError: ({ status }: GatewayError) =>
    failure(status, gatewayMessages.get(status) ?? "Request unavailable"),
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

/** Every other path, `/` included, goes to the Brain once Access and OpenCode's credential pass. */
const relayRequest = Effect.fn("Worker.relay")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  yield* verifyJwt(request);
  const env = yield* WorkerEnv;

  if (!env.BRAIN_ORIGIN || !env.BRAIN_RELAY_TOKEN || !env.BRAIN_PASSWORD)
    return yield* new GatewayError({ status: 503 });
  const web = yield* HttpServerRequest.toWeb(request);

  const relay = yield* BrainRelay.pipe(
    Effect.provide(
      BrainRelay.layer({
        origin: env.BRAIN_ORIGIN,
        // Proxy-only: it opens the Brain's private URL and nothing else.
        token: Redacted.make(env.BRAIN_RELAY_TOKEN),
        password: Redacted.make(env.BRAIN_PASSWORD),
      }),
    ),
  );

  const response = yield* relay.relay(web);

  return HttpServerResponse.raw(response, { status: response.status });
}, respondToFailures);

/**
 * Out-of-band Config repo recovery for a Brain that cannot boot, so it cannot be a Brain tool.
 * OpenCode serves no such path. It needs Access and the OpenCode credential (password or
 * pairing session token), which a cross-site page cannot attach; the body must be empty.
 */
const recoveryRoute = HttpRouter.route("*", "/api/recovery/config", (request) =>
  Effect.gen(function* () {
    const url = new URL(request.originalUrl, "http://worker.invalid");

    if (url.pathname !== "/api/recovery/config" || url.search || request.method !== "POST")
      return yield* new GatewayError({ status: 404 });
    yield* verifyJwt(request);
    const env = yield* WorkerEnv;
    const web = yield* HttpServerRequest.toWeb(request);

    if (!env.BRAIN_PASSWORD) return yield* new GatewayError({ status: 503 });

    if (Option.isNone(yield* openCodeSecret(web, Redacted.make(env.BRAIN_PASSWORD))))
      return yield* new CredentialRejected();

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

    // Recovery execs on the Brain, which the relay's proxy-only token cannot: it needs its own.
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

const relayRoute = HttpRouter.route("*", "*", relayRequest);

/**
 * Built once per isolate. `env` only arrives with each invocation, so routes read it from
 * `WorkerEnv`, which the adapter below provides as the request's context. Only public Access
 * keys outlive a request; assertions and credential decisions never do. Exact path matching
 * keeps `/api/healthz` from also answering `/API/healthz/`, which is relayed instead.
 */
export const { handler } = HttpRouter.toWebHandler(
  HttpRouter.addAll([healthRoute, recoveryRoute, relayRoute]).pipe(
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
