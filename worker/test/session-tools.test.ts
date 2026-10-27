import { Context, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { expect, test } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt.ts";
import { WorkerEnv, handler } from "../src/index.ts";

test("undo staged revert requires the exact authorized Session and rejects extra query and body", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;

    if (path === "/api/rpc/brain.gateway/authorize") {
      const { input: scope } = Schema.decodeUnknownSync(
        Schema.Struct({ input: BrainGatewayAuthorizeInput }),
      )(await request.json());

      return Response.json({
        output: { allowed: scope.directory === "/projects/one" && scope.sessionID === "ses_one" },
      });
    }

    forwarded.push(`${request.method} ${path}`);

    return new Response(null, { status: 204 });
  };

  const env = {
    GATEWAY_MODE: "local",
    LOCAL_JWT_JWKS: JSON.stringify(testJwks),
    LOCAL_JWT_ISSUER: testIssuer,
    LOCAL_JWT_AUDIENCE: testAudience,
    BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
    BRAIN_SPRITE_TOKEN: "fixture",
    BRAIN_PASSWORD: "fixture",
  };

  const request = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cf-Access-Jwt-Assertion", await signTestJwt());
    headers.set("X-Requested-With", "XMLHttpRequest");

    return handler(
      new Request(`http://localhost/api/oc${path}`, { ...init, headers }),
      // SAFETY: this test never requests static assets.
      Context.make(WorkerEnv, env as Env).pipe(Context.add(FetchHttpClient.Fetch, fetch)),
    );
  };

  const path = "/api/session/ses_one/revert?location[directory]=/projects/one";
  expect((await request(path, { method: "DELETE" })).status).toBe(204);
  expect(
    (
      await request("/api/session/ses_other/revert?location[directory]=/projects/one", {
        method: "DELETE",
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request("/api/session/ses_one/revert?location[directory]=/projects/two", {
        method: "DELETE",
      })
    ).status,
  ).toBe(403);
  expect((await request(`${path}&extra=x`, { method: "DELETE" })).status).toBe(400);
  expect(
    (
      await request(path, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extra: true }),
      })
    ).status,
  ).toBe(403);
  expect((await request(path, { method: "POST" })).status).toBe(404);
  expect(forwarded).toEqual(["DELETE /api/session/ses_one/revert"]);
});
