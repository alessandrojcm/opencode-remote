import { importJWK, SignJWT } from "jose";

// Public, deliberately committed test-only key. Never trust it in production.
export const testJwks = {
  keys: [
    {
      kty: "OKP",
      crv: "Ed25519",
      x: "zEEZ7X6rwhBW5UcGkSi7UxfIDuYlVQfk9x6NmSA5FmM",
      kid: "local-test",
      alg: "EdDSA",
    },
  ],
};

export const testIssuer = "http://local-access.test";
export const testAudience = "remote-opencode-local";

export async function signTestJwt(options: { audience?: string; expiration?: string } = {}) {
  const key = await importJWK(
    { ...testJwks.keys[0], d: "ZFX3JEb-CtTbPbd9cLr0xBoWI01iipY-Vq3p23rHmd0" },
    "EdDSA",
  );

  return new SignJWT({ email: "user@example.test" })
    .setProtectedHeader({ alg: "EdDSA", kid: "local-test" })
    .setIssuer(testIssuer)
    .setAudience(options.audience ?? testAudience)
    .setSubject("local-user")
    .setIssuedAt()
    .setExpirationTime(options.expiration ?? "5m")
    .sign(key);
}
