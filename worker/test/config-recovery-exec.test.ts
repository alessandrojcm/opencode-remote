import { Context, Effect, Layer, Redacted, Result, Schema } from "effect";
import { Sprites, SpritesSdk } from "@remote-opencode/sprites";
import { FetchHttpClient } from "effect/http";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt.ts";
import { OpenCodeUnauthorized } from "../src/brain-relay.ts";
import { ConfigRecovery, RECOVERY_COMMAND, RecoveryFailure } from "../src/config-recovery.ts";
import { WorkerEnv, handler } from "../src/index.ts";
import { SpriteExec } from "../src/sprites-exec.ts";

const credential = { prefix: "brain-", token: Redacted.make("private-token") } as const;

const env = {
  GATEWAY_MODE: "local",
  LOCAL_JWT_JWKS: JSON.stringify(testJwks),
  LOCAL_JWT_ISSUER: testIssuer,
  LOCAL_JWT_AUDIENCE: testAudience,
  BRAIN_SPRITE_NAME: "brain-test",
  BRAIN_SPRITE_TOKEN: "private-token",
  BRAIN_ORIGIN: "https://brain-test-abc.sprites.app",
  BRAIN_PASSWORD: "brain-password",
};

const openCodeAuthorization = `Basic ${btoa("opencode:brain-password")}`;

afterEach(() => vi.unstubAllGlobals());

for (const [name, layer] of [
  [
    "socket",
    (code: number) => {
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].addEventListener("message", () => pair[1].send(new Uint8Array([3, code])));

      return ConfigRecovery.layer("brain-test", env.BRAIN_ORIGIN, credential).pipe(
        Layer.provide(
          Layer.merge(
            SpriteExec.layerTest(() => Effect.succeed(pair[0])),
            Sprites.layerWithSdk(credential).pipe(
              Layer.provide(
                SpritesSdk.layerTest({
                  sprites: [
                    {
                      id: "1",
                      name: "brain-test",
                      status: "running",
                      labels: [],
                      url: env.BRAIN_ORIGIN,
                    },
                  ],
                }),
              ),
            ),
          ),
        ),
      );
    },
  ],
  [
    "memory",
    (code: number) =>
      ConfigRecovery.layerTest(code === 0 ? Effect.void : Effect.fail(new RecoveryFailure())),
  ],
] as const) {
  describe(`ConfigRecovery ${name} contract`, () => {
    test("returns success only for zero exit and safely projects failure", async () => {
      for (const code of [0, 7]) {
        const result = await Effect.runPromise(
          Effect.flatMap(ConfigRecovery, (s) => s.restore).pipe(
            Effect.result,
            Effect.provide(layer(code)),
          ),
        );

        expect(Result.isSuccess(result)).toBe(code === 0);
        expect(JSON.stringify(result)).not.toContain("private-token");
      }
    });
  });
}

test("authenticated endpoint sends only the fixed command and handles empty streams", async () => {
  const calls: URL[] = [];
  vi.stubGlobal("fetch", async () =>
    Response.json({ id: "1", name: "brain-test", status: "running", url: env.BRAIN_ORIGIN }),
  );

  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    const pair = new WebSocketPair();
    pair[1].accept();
    pair[1].addEventListener("message", () => {
      pair[1].send(new Uint8Array([2, 115, 101, 99, 114, 101, 116]));
      pair[1].send(new Uint8Array([3, 0]));
    });

    return new Response(null, { status: 101, webSocket: pair[0] });
  };

  const request = async (
    suffix: string,
    body: BodyInit | null,
    auth = true,
    authorization = openCodeAuthorization,
  ) => {
    const headers = new Headers({ Authorization: authorization });

    if (auth) headers.set("Cf-Access-Jwt-Assertion", await signTestJwt());

    // SAFETY: the fixture supplies every binding these requests read.
    const context = Context.make(WorkerEnv, env as Env).pipe(
      Context.add(FetchHttpClient.Fetch, fetch),
    );

    return handler(
      new Request(`http://localhost/api/recovery/config${suffix}`, {
        method: "POST",
        headers,
        body,
      }),
      context,
    );
  };

  expect((await request("", null)).status).toBe(200);
  expect(
    (
      await request(
        "",
        new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
      )
    ).status,
  ).toBe(200);
  expect((await request("", "{}")).status).toBe(400);
  expect((await request("?name=other", null)).status).toBe(404);
  expect((await request("", null, false)).status).toBe(401);

  // Access alone is not enough: the OpenCode credential is required too.
  for (const authorization of ["", `Basic ${btoa("opencode:wrong")}`]) {
    const rejected = await request("", null, true, authorization);

    expect(rejected.status).toBe(401);
    expect(Schema.decodeUnknownSync(OpenCodeUnauthorized)(await rejected.json())).toEqual(
      OpenCodeUnauthorized.make({ message: "Authentication required" }),
    );
  }

  expect(calls).toHaveLength(2);

  for (const url of calls) {
    expect(url.pathname).toBe("/v1/sprites/brain-test/exec");
    expect(url.searchParams.getAll("cmd")).toEqual(RECOVERY_COMMAND);
  }
});

test("bad Brain names and failed execs never expose upstream output", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", async () =>
    Response.json({ id: "1", name: "brain-test", status: "running", url: env.BRAIN_ORIGIN }),
  );

  const fetch: typeof globalThis.fetch = async () => {
    calls++;

    return new Response("private-token upstream details", { status: 500 });
  };

  const request = async (name: string) => {
    // SAFETY: the fixture supplies every binding these requests read.
    const context = Context.make(WorkerEnv, { ...env, BRAIN_SPRITE_NAME: name } as Env).pipe(
      Context.add(FetchHttpClient.Fetch, fetch),
    );

    return handler(
      new Request("http://localhost/api/recovery/config", {
        method: "POST",
        headers: {
          Authorization: openCodeAuthorization,
          "Cf-Access-Jwt-Assertion": await signTestJwt(),
        },
      }),
      context,
    );
  };

  expect((await request("sbx-not-a-brain")).status).toBe(502);
  expect(calls).toBe(0);
  const result = await request("brain-test");
  expect(result.status).toBe(502);
  expect(await result.text()).not.toContain("private-token");
  expect(calls).toBe(1);
});

test("authoritative metadata must match configured origin before any exec", async () => {
  let execCalls = 0;
  let metadataUrl = "https://brain-other.sprites.app";
  const metadataRequests: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    metadataRequests.push(new Request(input, init));

    return Response.json({ id: "1", name: "brain-test", status: "running", url: metadataUrl });
  });

  const fetch: typeof globalThis.fetch = async () => {
    execCalls++;

    return new Response(null, { status: 500 });
  };

  // SAFETY: the fixture supplies every binding these requests read.
  const context = Context.make(WorkerEnv, env as Env).pipe(
    Context.add(FetchHttpClient.Fetch, fetch),
  );

  const request = async () =>
    handler(
      new Request("http://localhost/api/recovery/config", {
        method: "POST",
        headers: {
          Authorization: openCodeAuthorization,
          "Cf-Access-Jwt-Assertion": await signTestJwt(),
        },
      }),
      context,
    );

  expect((await request()).status).toBe(502);
  expect(execCalls).toBe(0);
  metadataUrl = env.BRAIN_ORIGIN;
  expect((await request()).status).toBe(502);
  expect(execCalls).toBe(1);
  expect(metadataRequests).toHaveLength(2);
  expect(metadataRequests[0]!.url).toBe("https://api.sprites.dev/v1/sprites/brain-test");
  expect(metadataRequests[0]!.headers.get("Authorization")).toBe("Bearer private-token");

  // SAFETY: the fixture deliberately omits the origin binding; everything else read is supplied.
  const missing = Context.make(WorkerEnv, { ...env, BRAIN_ORIGIN: undefined } as Env).pipe(
    Context.add(FetchHttpClient.Fetch, fetch),
  );

  const withoutOrigin = await handler(
    new Request("http://localhost/api/recovery/config", {
      method: "POST",
      headers: {
        Authorization: openCodeAuthorization,
        "Cf-Access-Jwt-Assertion": await signTestJwt(),
      },
    }),
    missing,
  );

  expect(withoutOrigin.status).toBe(503);
  expect(metadataRequests).toHaveLength(2);
  expect(execCalls).toBe(1);
});
