// Async test bodies drive the Workers fetch export, a Promise contract.
import { exports } from "cloudflare:workers";
import { expect, test } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt";
import worker from "../src/index.ts";

const configured = {
  LOCAL_JWT_JWKS: JSON.stringify(testJwks),
  LOCAL_JWT_ISSUER: testIssuer,
  LOCAL_JWT_AUDIENCE: testAudience,
};

test("executes the handler inside workerd", async () => {
  expect(navigator.userAgent).toBe("Cloudflare-Workers");

  const response = await exports.default.fetch("https://example.test/api/healthz", {
    headers: { "Cf-Access-Jwt-Assertion": await signTestJwt() },
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ service: "worker", status: "ok" });
});

test("rejects missing, forged, expired and wrong-audience JWTs", async () => {
  for (const token of [
    "",
    "forged",
    await signTestJwt({ expiration: "-1h" }),
    await signTestJwt({ audience: "other" }),
  ]) {
    expect(
      (
        await exports.default.fetch("https://example.test/api/healthz", {
          headers: { "Cf-Access-Jwt-Assertion": token },
        })
      ).status,
    ).toBe(401);
  }
});

test("does not expose unimplemented API routes", async () => {
  for (const path of ["/api/projects", "/api/healthz/", "/auth/callback", "/oauth/authorize"])
    expect((await exports.default.fetch(`https://example.test${path}`)).status).toBe(404);
});

test("reports a missing or malformed local JWT configuration as unavailable", async () => {
  const token = await signTestJwt();

  for (const overrides of [
    { LOCAL_JWT_JWKS: undefined },
    { LOCAL_JWT_ISSUER: undefined },
    { LOCAL_JWT_AUDIENCE: undefined },
    { LOCAL_JWT_JWKS: "not json" },
    { LOCAL_JWT_JWKS: JSON.stringify({ keys: "none" }) },
    { LOCAL_JWT_JWKS: JSON.stringify({ keys: [] }) },
    { LOCAL_JWT_JWKS: JSON.stringify({ keys: [{ kty: "bogus" }] }) },
  ]) {
    // SAFETY: the health route never reads ASSETS, so the fixture omits the binding.
    const env = { ...configured, ...overrides } as Env;

    const response = await worker.fetch(
      new Request("https://example.test/api/healthz", {
        headers: { "Cf-Access-Jwt-Assertion": token },
      }),
      env,
    );

    expect(response.status).toBe(503);
  }
});

test("serves the shell, not 404, outside the reserved prefixes and the exact health path", async () => {
  for (const path of ["/api", "/auth", "/oauth", "/API/healthz", "/API/projects"]) {
    const response = await exports.default.fetch(`https://example.test${path}`, {
      headers: { Accept: "text/html" },
    });

    expect(response.status, path).toBe(200);
    expect(await response.text()).toContain("_app/immutable/");
  }
});

test("serves the static shell for browser deep links", async () => {
  const response = await exports.default.fetch("https://example.test/projects/example", {
    headers: { Accept: "text/html" },
  });

  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('lang="en"');
  expect(html).toContain("_app/immutable/");
});
