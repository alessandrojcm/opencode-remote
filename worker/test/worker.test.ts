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
  // SAFETY: health reads only the JWT bindings supplied here.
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
    ["/api/event", ""],
    ["/api/pty/pty_one/connect?ticket=fixture", "websocket"],
  ]) {
    // SAFETY: unauthorized requests never reach the Brain bindings.
    const env = configured as Env;

    const response = await worker.fetch(
      new Request(`http://localhost${path}`, {
        headers: {
          "Cf-Access-Jwt-Assertion": await signTestJwt({ expiration: "-1h" }),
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
    // SAFETY: the health route reads only the JWT bindings, so the fixture omits the rest.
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

test("every path, including / and alternate spellings, is relayed only behind Access", async () => {
  for (const path of [
    "/",
    "/api/info",
    "/api/healthz/",
    "/API/healthz",
    "/%61pi/info",
    "/api//session",
    "/auth/connect/code",
    "/api/recovery/config/",
  ]) {
    const denied = await exports.default.fetch(`http://localhost${path}`, {
      headers: { Accept: "text/html" },
    });

    expect(denied.status, path).toBe(401);
    expect(denied.headers.get("Cache-Control"), path).toBe("no-store");

    // With Access, the unconfigured test Worker has no Brain to relay to.
    const relayed = await exports.default.fetch(`http://localhost${path}`, {
      headers: { "Cf-Access-Jwt-Assertion": await signTestJwt() },
    });

    expect(relayed.status, path).toBe(503);
  }
});
