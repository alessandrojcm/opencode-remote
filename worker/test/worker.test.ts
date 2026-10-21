// Async test bodies drive the Workers fetch export, a Promise contract.
import { exports } from "cloudflare:workers";
import { expect, test } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt";
import worker from "../src/index.ts";

const configured = {
  GATEWAY_MODE: "local",
  LOCAL_JWT_JWKS: JSON.stringify(testJwks),
  LOCAL_JWT_ISSUER: testIssuer,
  LOCAL_JWT_AUDIENCE: testAudience,
};

test("production never trusts the committed local test key", async () => {
  // SAFETY: health does not use the ASSETS binding.
  const env = { ...configured, GATEWAY_MODE: "production" } as Env;

  const response = await worker.fetch(
    new Request("https://opencode.alessandrojcm.dev/api/healthz", {
      headers: { "Cf-Access-Jwt-Assertion": await signTestJwt() },
    }),
    env,
  );

  expect(response.status).toBe(503);
});

test("expired Sign-in gets a non-cacheable 401 for fetch streams and Pty upgrades, not login HTML", async () => {
  for (const [path, upgrade] of [
    ["/api/oc/api/event", ""],
    ["/api/oc/api/pty/pty_one/connect?location[directory]=/projects/one", "websocket"],
  ]) {
    // SAFETY: unauthorized requests never reach ASSETS or the Brain.
    const env = configured as Env;

    const response = await worker.fetch(
      new Request(`http://localhost${path}`, {
        headers: {
          "Cf-Access-Jwt-Assertion": await signTestJwt({ expiration: "-1h" }),
          "X-Requested-With": "remote-opencode",
          Upgrade: upgrade!,
        },
      }),
      env,
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Location")).toBeNull();
    expect(await response.text()).toBe("Unauthorized");
  }
});

test("executes the handler inside workerd", async () => {
  expect(navigator.userAgent).toBe("Cloudflare-Workers");

  const response = await exports.default.fetch("http://localhost/api/healthz", {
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
        await exports.default.fetch("http://localhost/api/healthz", {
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
      new Request("http://localhost/api/healthz", {
        headers: { "Cf-Access-Jwt-Assertion": token },
      }),
      env,
    );

    expect(response.status).toBe(503);
  }
});

test("reserved roots and alternate spellings cannot fall back to the public shell", async () => {
  for (const path of [
    "/api",
    "/auth",
    "/oauth",
    "/API/healthz",
    "/API/projects",
    "/%61pi/oc/api/info",
    "/api//oc/api/info",
  ]) {
    const response = await exports.default.fetch(`https://example.test${path}`, {
      headers: { Accept: "text/html" },
    });

    expect(response.status, path).toBe(404);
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
