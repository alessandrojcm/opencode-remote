import { exports } from "cloudflare:workers";
import { expect, test } from "vite-plus/test";
import { signTestJwt } from "../../tooling/test/jwt";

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
  expect((await exports.default.fetch("https://example.test/api/projects")).status).toBe(404);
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
