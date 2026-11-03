import { importJWK, SignJWT } from "jose";

// Public development-only identity. The production gateway never trusts this key.
export const localJwks = {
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

export const localIssuer = "http://local-access.test";
export const localAudience = "remote-opencode-local";

export async function signLocalJwt(options: { audience?: string; expiration?: string } = {}) {
  const key = await importJWK(
    { ...localJwks.keys[0], d: "ZFX3JEb-CtTbPbd9cLr0xBoWI01iipY-Vq3p23rHmd0" },
    "EdDSA",
  );

  return new SignJWT({ email: "user@example.test" })
    .setProtectedHeader({ alg: "EdDSA", kid: "local-test" })
    .setIssuer(localIssuer)
    .setAudience(options.audience ?? localAudience)
    .setSubject("local-user")
    .setIssuedAt()
    .setExpirationTime(options.expiration ?? "5m")
    .sign(key);
}
