import { Effect, Layer, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, test } from "vite-plus/test";
import { testAudience, testIssuer, testJwks } from "../../tooling/test/jwt.ts";
import { AccessJwt, AccessKeys, Unauthorized } from "../src/access-jwt.ts";

let rsa: Awaited<ReturnType<typeof generateKeyPair>>;
let publicRsa: Awaited<ReturnType<typeof exportJWK>>;

beforeAll(async () => {
  rsa = await generateKeyPair("RS256");
  publicRsa = { ...(await exportJWK(rsa.publicKey)), kid: "access-key", alg: "RS256" };
});

const productionIssuer = "https://team-fixture.cloudflareaccess.com";

const sign = async (local: boolean, issuer: string, audience: string, expiration = "5m") => {
  const key = local
    ? await importJWK(
        { ...testJwks.keys[0], d: "ZFX3JEb-CtTbPbd9cLr0xBoWI01iipY-Vq3p23rHmd0" },
        "EdDSA",
      )
    : rsa.privateKey;

  const jwt = new SignJWT({ email: "user@example.test" })
    .setProtectedHeader({
      alg: local ? "EdDSA" : "RS256",
      kid: local ? "local-test" : "access-key",
    })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject("user-fixture")
    .setIssuedAt();

  if (expiration) jwt.setExpirationTime(expiration);

  return jwt.sign(key);
};

for (const local of [false, true]) {
  describe(`AccessJwt contract: ${local ? "local signed key" : "production Access keys"}`, () => {
    const issuer = local ? testIssuer : productionIssuer;

    const layer = () =>
      local
        ? AccessJwt.layerLocal(issuer, testAudience, JSON.stringify(testJwks))
        : AccessJwt.layer(issuer, testAudience).pipe(
            Layer.provide(AccessKeys.layer),
            Layer.provide(
              Layer.succeed(FetchHttpClient.Fetch, async (input, init) => {
                const request = new Request(input, init);
                expect(request.url).toBe(
                  "https://team-fixture.cloudflareaccess.com/cdn-cgi/access/certs",
                );
                expect(request.redirect).toBe("manual");

                return Response.json({ keys: [publicRsa] });
              }),
            ),
          );

    const verify = (assertion: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const auth = yield* AccessJwt;

          return yield* auth.verify(assertion);
        }).pipe(Effect.result, Effect.provide(layer())),
      );

    test("accepts a signed assertion for this issuer and audience", async () => {
      expect(Result.isSuccess(await verify(await sign(local, issuer, testAudience)))).toBe(true);
    });

    test("rejects missing, forged, expired, wrong-issuer, wrong-audience and no-expiry assertions", async () => {
      for (const token of [
        "",
        "forged",
        await sign(local, issuer, testAudience, "-1h"),
        await sign(local, "https://other.cloudflareaccess.com", testAudience),
        await sign(local, issuer, "wrong-audience"),
        await sign(local, issuer, testAudience, ""),
      ]) {
        expect(Result.getFailure(await verify(token))).toMatchObject({
          value: expect.any(Unauthorized),
        });
      }
    });
  });
}

test("production rejects even a correctly signed local test key", async () => {
  const awaitToken = await sign(true, productionIssuer, testAudience);

  const layer = AccessJwt.layer(productionIssuer, testAudience).pipe(
    Layer.provide(AccessKeys.layer),
    Layer.provide(
      Layer.succeed(FetchHttpClient.Fetch, async () => Response.json({ keys: [publicRsa] })),
    ),
  );

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const auth = yield* AccessJwt;
      yield* auth.verify(awaitToken);
    }).pipe(Effect.result, Effect.provide(layer)),
  );

  expect(Result.getFailure(result)).toMatchObject({ value: expect.any(Unauthorized) });
});
