import { Context, Schema } from "effect";
import { BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { FetchHttpClient } from "effect/http";
import { expect, test } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt.ts";
import { WorkerEnv, handler } from "../src/index.ts";

const env = {
  GATEWAY_MODE: "local",
  LOCAL_JWT_JWKS: JSON.stringify(testJwks),
  LOCAL_JWT_ISSUER: testIssuer,
  LOCAL_JWT_AUDIENCE: testAudience,
  BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
  BRAIN_SPRITE_TOKEN: "restricted-brain-token",
  BRAIN_PASSWORD: "brain-password",
};

const request = async (path: string, fetch: typeof globalThis.fetch, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set("Cf-Access-Jwt-Assertion", await signTestJwt());

  return handler(
    new Request(`http://localhost${path}`, { ...init, headers }),
    // SAFETY: the stub only handles Brain RPC/OpenCode requests.
    Context.make(WorkerEnv, env as Env).pipe(Context.add(FetchHttpClient.Fetch, fetch)),
  );
};

const authorize = async (call: Request) => {
  const { input } = Schema.decodeUnknownSync(Schema.Struct({ input: BrainGatewayAuthorizeInput }))(
    await call.json(),
  );

  return input;
};

const json = (body: Schema.Json) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
  body: JSON.stringify(body),
});

test("commands and skills are explicit Project reads and preserve Project authorization", async () => {
  const authorization: BrainGatewayAuthorizeInput[] = [];
  const forwarded: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);

    if (url.pathname === "/api/rpc/brain.gateway/authorize") {
      const input = await authorize(call);
      authorization.push(input);

      return Response.json({ output: { allowed: input.directory === "/projects/one" } });
    }

    forwarded.push(call);

    return Response.json({ data: [] });
  };

  for (const name of ["command", "skill"]) {
    const response = await request(`/api/oc/api/${name}?location[directory]=/projects/one`, fetch);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  }

  expect(forwarded.map((call) => new URL(call.url).pathname)).toEqual([
    "/api/command",
    "/api/skill",
  ]);
  expect(
    forwarded.map((call) => new URL(call.url).searchParams.get("location[directory]")),
  ).toEqual(["/projects/one", "/projects/one"]);
  expect(authorization).toEqual([{ directory: "/projects/one" }, { directory: "/projects/one" }]);

  expect(
    (await request("/api/oc/api/command?location[directory]=/projects/two", fetch)).status,
  ).toBe(403);
  expect(
    (await request("/api/oc/api/skill?location[directory]=/projects/one&other=1", fetch)).status,
  ).toBe(400);
  expect((await request("/api/oc/api/command", fetch)).status).toBe(403);
  expect((await request("/api/oc/api/skill", fetch)).status).toBe(403);
  expect(forwarded).toHaveLength(2);
});

test("chat mutations require the Session's authoritative Project Location", async () => {
  const authorization: BrainGatewayAuthorizeInput[] = [];
  const forwarded: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);

    if (new URL(call.url).pathname === "/api/rpc/brain.gateway/authorize") {
      const input = await authorize(call);
      authorization.push(input);

      return Response.json({
        output: {
          allowed: input.directory === "/projects/one" && input.sessionID === "ses_project",
        },
      });
    }

    forwarded.push(call);

    return new Response(null, { status: 204 });
  };

  for (const [path, body] of [
    ["/api/session/ses_project/command", { name: "review", text: "do it" }],
    ["/api/session/ses_project/compact", {}],
    ["/api/session/ses_project/shell", { command: "pwd" }],
  ] as const) {
    expect(
      (await request(`/api/oc${path}?location[directory]=/projects/one`, fetch, json(body))).status,
    ).toBe(204);
  }

  for (const path of ["/api/session/ses_other/command", "/api/session/ses_other/compact"]) {
    expect(
      (
        await request(
          `/api/oc${path}?location[directory]=/projects/one`,
          fetch,
          json({ name: "review", text: "do it" }),
        )
      ).status,
    ).toBe(403);
  }

  expect(authorization.map(({ directory, sessionID }) => ({ directory, sessionID }))).toEqual([
    { directory: "/projects/one", sessionID: "ses_project" },
    { directory: "/projects/one", sessionID: "ses_project" },
    { directory: "/projects/one", sessionID: "ses_project" },
    { directory: "/projects/one", sessionID: "ses_other" },
    { directory: "/projects/one", sessionID: "ses_other" },
  ]);
  expect(forwarded.map((call) => new URL(call.url).pathname)).toEqual([
    "/api/session/ses_project/command",
    "/api/session/ses_project/compact",
    "/api/session/ses_project/shell",
  ]);
});

test("Session commands validate attachments and reject undeclared body keys", async () => {
  const forwarded: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);

    if (new URL(call.url).pathname === "/api/rpc/brain.gateway/authorize")
      return Response.json({ output: { allowed: true } });

    forwarded.push(call);

    return new Response(null, { status: 204 });
  };

  const path = "/api/oc/api/session/ses_project/command?location[directory]=/projects/one";

  expect(
    (
      await request(
        path,
        fetch,
        json({ name: "review", files: [{ uri: "file:///projects/one/src/main.ts" }] }),
      )
    ).status,
  ).toBe(204);
  expect(
    (
      await request(
        path,
        fetch,
        json({ name: "review", files: [{ uri: "file:///srv/brain/secret" }] }),
      )
    ).status,
  ).toBe(403);
  expect((await request(path, fetch, json({ name: "review", cwd: "/srv/brain" }))).status).toBe(
    403,
  );

  expect(forwarded).toHaveLength(1);
  expect(await forwarded[0]!.json()).toEqual({
    name: "review",
    files: [{ uri: "file:///projects/one/src/main.ts" }],
  });
});

test("an empty streamed compact body is accepted and relayed without widening Session scope", async () => {
  const forwarded: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);

    if (new URL(call.url).pathname === "/api/rpc/brain.gateway/authorize")
      return Response.json({ output: { allowed: true } });

    forwarded.push(call);

    return Response.json({ data: { id: "ses_project" } });
  };

  const empty = new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });

  const response = await request(
    "/api/oc/api/session/ses_project/compact?location[directory]=/projects/one",
    fetch,
    {
      method: "POST",
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: empty,
    },
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(forwarded).toHaveLength(1);
  expect(await forwarded[0]!.text()).toBe("{}");
});
