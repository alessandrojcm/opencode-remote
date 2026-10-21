import { Context, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { createLocalJWKSet, jwtVerify } from "jose";

export class AuthUnconfigured extends Schema.TaggedError<AuthUnconfigured>()(
  "AuthUnconfigured",
  {},
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

const LocalKeys = Schema.Struct({
  keys: Schema.NonEmptyArray(
    Schema.Struct({
      kty: Schema.Literal("OKP"),
      crv: Schema.Literal("Ed25519"),
      x: Schema.NonEmptyString,
      kid: Schema.optional(Schema.String),
      alg: Schema.optional(Schema.Literal("EdDSA")),
      use: Schema.optional(Schema.Literal("sig")),
    }),
  ),
});

const AccessKeys = Schema.Struct({
  keys: Schema.NonEmptyArray(
    Schema.Struct({
      kty: Schema.Literal("RSA"),
      n: Schema.NonEmptyString,
      e: Schema.NonEmptyString,
      kid: Schema.NonEmptyString,
      alg: Schema.optional(Schema.Literal("RS256")),
      use: Schema.optional(Schema.Literal("sig")),
    }),
  ),
});

export interface AccessJwtVerifier {
  readonly verify: (assertion: string) => Effect.Effect<void, Unauthorized | AuthUnconfigured>;
}

/** Signature, issuer, audience and required expiry are verified in both implementations. */
export class AccessJwt extends Context.Service<AccessJwt, AccessJwtVerifier>()(
  "@remote-opencode/AccessJwt",
) {
  static readonly layerHttp = (issuer: string, audience: string) =>
    Layer.effect(
      AccessJwt,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;
        const origin = URL.parse(issuer);

        const configured =
          origin?.protocol === "https:" &&
          origin.hostname.endsWith(".cloudflareaccess.com") &&
          origin.origin === issuer &&
          !!audience;

        return AccessJwt.of({
          verify: Effect.fn("AccessJwt.verify")(function* (assertion) {
            if (!configured) return yield* new AuthUnconfigured();

            if (!assertion) return yield* new Unauthorized();

            const jwks = yield* Effect.gen(function* () {
              const response = yield* http.get(`${issuer}/cdn-cgi/access/certs`);

              if (response.status !== 200) return yield* new AuthUnconfigured();

              return yield* Schema.decodeUnknownEffect(AccessKeys)(yield* response.json);
            }).pipe(
              Effect.timeout("10 seconds"),
              Effect.mapError(() => new AuthUnconfigured()),
            );

            const keys = createLocalJWKSet({ keys: [...jwks.keys] });
            yield* Effect.tryPromise({
              try: () =>
                jwtVerify(assertion, keys, {
                  issuer,
                  audience,
                  algorithms: ["RS256"],
                  requiredClaims: ["exp", "iat", "sub"],
                }),
              catch: () => new Unauthorized(),
            });
          }),
        });
      }),
    );

  static readonly layer = (issuer: string, audience: string) =>
    AccessJwt.layerHttp(issuer, audience).pipe(
      Layer.provide(
        FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
        ),
      ),
    );

  /** Test-signed JWTs only. The composition root restricts this Layer to local loopback requests. */
  static readonly layerLocal = (issuer: string, audience: string, publicKeys: string) =>
    Layer.succeed(
      AccessJwt,
      AccessJwt.of({
        verify: Effect.fn("AccessJwt.verifyLocal")(function* (assertion) {
          if (!issuer || !audience) return yield* new AuthUnconfigured();

          const jwks = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(LocalKeys))(
            publicKeys,
          ).pipe(Effect.mapError(() => new AuthUnconfigured()));

          const keys = createLocalJWKSet({ keys: [...jwks.keys] });
          yield* Effect.tryPromise({
            try: () =>
              jwtVerify(assertion, keys, {
                issuer,
                audience,
                algorithms: ["EdDSA"],
                requiredClaims: ["exp", "iat", "sub"],
              }),
            catch: () => new Unauthorized(),
          });
        }),
      }),
    );
}
