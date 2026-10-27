import { Context, type Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect, test } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt.ts";
import { WorkerEnv, handler } from "../src/index.ts";

test("only authenticated exact checkpoint RPCs accept strictly validated inputs", async () => {
  const calls: string[] = [];

  const env = {
    GATEWAY_MODE: "local",
    LOCAL_JWT_JWKS: JSON.stringify(testJwks),
    LOCAL_JWT_ISSUER: testIssuer,
    LOCAL_JWT_AUDIENCE: testAudience,
    BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
    BRAIN_SPRITE_TOKEN: "token",
    BRAIN_PASSWORD: "password",
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    calls.push(new URL(call.url).pathname);

    return Response.json({
      output: new URL(call.url).pathname.endsWith("recoveryStatus")
        ? {
            candidate: {
              bootId: "00000000-0000-4000-8000-000000000000",
              revisions: { skills: null, opencode: null },
              valid: true,
              verified: false,
            },
            checkpoint: null,
          }
        : { ok: true },
    });
  };

  const post = async (method: string, input: Schema.Json, authenticated = true) => {
    const headers = new Headers({
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    });

    if (authenticated) headers.set("Cf-Access-Jwt-Assertion", await signTestJwt());

    // SAFETY: these tests never invoke the static asset binding.
    const context = Context.make(WorkerEnv, env as Env).pipe(
      Context.add(FetchHttpClient.Fetch, fetch),
    );

    return handler(
      new Request(`http://localhost/api/brain/brain.config/${method}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ input }),
      }),
      context,
    );
  };

  const input = {
    bootId: "00000000-0000-4000-8000-000000000000",
    revisions: { skills: null, opencode: null },
    acknowledged: true,
  };

  expect((await post("recoveryStatus", {})).status).toBe(200);
  expect((await post("confirmRecovery", input)).status).toBe(200);
  expect((await post("confirmRecovery", { ...input, acknowledged: false })).status).toBe(400);
  expect(
    (await post("confirmRecovery", { ...input, revisions: { ...input.revisions, extra: true } }))
      .status,
  ).toBe(400);
  expect((await post("confirmRecovery", input, false)).status).toBe(401);
  expect((await post("arbitrary", {})).status).toBe(404);
  expect(calls).toEqual([
    "/api/rpc/brain.config/recoveryStatus",
    "/api/rpc/brain.config/confirmRecovery",
  ]);
});
