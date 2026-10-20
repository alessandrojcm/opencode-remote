import { Health } from "@remote-opencode/contracts";
import { Context, Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { createLocalJWKSet, jwtVerify } from "jose";

/** The bindings workerd passes to this invocation's `fetch`; provided per request. */
export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("@remote-opencode/WorkerEnv") {}

/** The local JWT probe's issuer, audience or key set is missing or malformed. */
class LocalJwtUnconfigured extends Schema.TaggedError<LocalJwtUnconfigured>()(
  "LocalJwtUnconfigured",
  {},
) {}

/** The `Cf-Access-Jwt-Assertion` header is missing or does not verify. */
class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

/**
 * The probe verifies EdDSA only, so the key set must hold public Ed25519 keys; anything else is
 * misconfiguration (503), not a bad assertion (401). Private key members are dropped.
 */
const PublicJwks = Schema.Struct({
  keys: Schema.NonEmptyArray(
    Schema.Struct({
      kty: Schema.Literal("OKP"),
      crv: Schema.Literal("Ed25519"),
      x: Schema.String,
      kid: Schema.optional(Schema.String),
      alg: Schema.optional(Schema.Literal("EdDSA")),
      use: Schema.optional(Schema.Literal("sig")),
    }),
  ),
});

const decodeJwks = Schema.decodeUnknownEffect(Schema.fromJsonString(PublicJwks));

/** Verifies the local test-signed Access assertion; real Access arrives in ticket 33. */
const verifyLocalJwt = Effect.fn("Worker.verifyLocalJwt")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const env = yield* WorkerEnv;
  const { LOCAL_JWT_JWKS: jwks, LOCAL_JWT_ISSUER: issuer, LOCAL_JWT_AUDIENCE: audience } = env;

  if (!jwks || !issuer || !audience) return yield* new LocalJwtUnconfigured();

  const { keys } = yield* decodeJwks(jwks).pipe(Effect.mapError(() => new LocalJwtUnconfigured()));

  const keySet = yield* Effect.try({
    try: () => createLocalJWKSet({ keys: [...keys] }),
    catch: () => new LocalJwtUnconfigured(),
  });

  yield* Effect.tryPromise({
    try: () =>
      jwtVerify(request.headers["cf-access-jwt-assertion"] ?? "", keySet, {
        issuer,
        audience,
        algorithms: ["EdDSA"],
      }),
    catch: () => new Unauthorized(),
  });
});

const healthRoute = HttpRouter.route("*", "/api/healthz", (request) =>
  verifyLocalJwt(request).pipe(
    Effect.andThen(HttpServerResponse.schemaJson(Health)({ service: "worker", status: "ok" })),
    Effect.catchTags({
      LocalJwtUnconfigured: () =>
        Effect.succeed(
          HttpServerResponse.text("Local JWT probe is not configured", { status: 503 }),
        ),
      Unauthorized: () => Effect.succeed(HttpServerResponse.text("Unauthorized", { status: 401 })),
    }),
  ),
);

/** No product API is exposed until ticket 33 implements the Access gateway. */
const reservedPrefixes = ["/api/", "/auth/", "/oauth/"];

/**
 * Reserved prefixes are 404; everything else is the SvelteKit shell and its assets, including
 * SPA deep links. One route checks the prefix because the router's `/api/*` also matches `/api`.
 */
const fallbackRoute = HttpRouter.route("*", "*", (request) =>
  Effect.gen(function* () {
    const path = new URL(request.url, "http://worker.invalid").pathname;

    if (reservedPrefixes.some((prefix) => path.startsWith(prefix)))
      return HttpServerResponse.text("Not found", { status: 404 });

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
const { handler } = HttpRouter.toWebHandler(HttpRouter.addAll([healthRoute, fallbackRoute]), {
  disableLogger: true,
  routerConfig: { caseSensitive: true, ignoreTrailingSlash: false, ignoreDuplicateSlashes: false },
});

// effect-boundary: the Workers fetch export
export default {
  fetch: (request, env) => handler(request, Context.make(WorkerEnv, env)),
} satisfies ExportedHandler<Env>;
