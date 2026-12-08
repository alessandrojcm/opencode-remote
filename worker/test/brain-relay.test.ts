import { Context, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect, test } from "vite-plus/test";
import { signTestJwt, testAudience, testIssuer, testJwks } from "../../tooling/test/jwt.ts";
import { OpenCodeUnauthorized } from "../src/brain-relay.ts";
import { WorkerEnv, handler } from "../src/index.ts";

const env = {
  GATEWAY_MODE: "local",
  LOCAL_JWT_JWKS: JSON.stringify(testJwks),
  LOCAL_JWT_ISSUER: testIssuer,
  LOCAL_JWT_AUDIENCE: testAudience,
  BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
  BRAIN_RELAY_TOKEN: "proxy-only-relay-token",
  BRAIN_PASSWORD: "brain-password",
};

const basic = (secret: string, username = "opencode") => `Basic ${btoa(`${username}:${secret}`)}`;

const hmac = async (key: BufferSource, data: string) =>
  new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
      new TextEncoder().encode(data),
    ),
  );

/** OpenCode's session token construction (`ServerAuth.issueSession`, `@opencode/server` 2.4.3). */
const sessionToken = async (password: string, expires: number) => {
  const key = await hmac(new TextEncoder().encode(password), "opencode-session-v1");
  const signature = btoa(String.fromCharCode(...(await hmac(key, String(expires)))));

  return `${expires}.${signature.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
};

const inAMonth = () => Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;

/** Records what reached the Brain and answers with `respond`. */
const brain = (
  respond: (request: Request) => Response | Promise<Response> = () => Response.json({}),
) => {
  const calls: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    calls.push(call);

    return respond(call);
  };

  return { calls, fetch };
};

const request = async (
  path: string,
  fetch: typeof globalThis.fetch,
  init: RequestInit = {},
  access = true,
) => {
  const headers = new Headers(init.headers);

  if (access) headers.set("Cf-Access-Jwt-Assertion", await signTestJwt());

  return handler(
    new Request(`http://localhost${path}`, { ...init, headers }),
    // SAFETY: the fixture supplies every binding these requests read.
    Context.make(WorkerEnv, env as Env).pipe(Context.add(FetchHttpClient.Fetch, fetch)),
  );
};

test("without a valid Access assertion nothing reaches the Brain, credential or not", async () => {
  const { calls, fetch } = brain();

  for (const path of ["/", "/api/info", "/api/event", "/auth/connect/code", "/api/pair"]) {
    const response = await request(
      path,
      fetch,
      { headers: { Authorization: basic("brain-password") } },
      false,
    );

    expect(response.status, path).toBe(401);
    expect(response.headers.get("Cache-Control"), path).toBe("no-store");
  }

  expect(calls).toHaveLength(0);
});

test("bad, expired, tampered and foreign OpenCode credentials get 401 without a Brain request", async () => {
  const { calls, fetch } = brain();
  const valid = await sessionToken("brain-password", inAMonth());
  const [expiry = "", signature = ""] = valid.split(".");

  for (const authorization of [
    "",
    "Bearer brain-password",
    basic("wrong-password"),
    basic("brain-password", "admin"),
    basic(""),
    basic(await sessionToken("brain-password", Math.floor(Date.now() / 1000) - 1)),
    basic(await sessionToken("other-password", inAMonth())),
    basic(`${Number(expiry) + 1}.${signature}`),
    // Always a different last character, so the tampered signature never equals the real one.
    basic(`${expiry}.${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`),
    basic(valid.replace(".", "")),
    "Basic not-base64!",
  ]) {
    const response = await request("/api/session", fetch, {
      headers: authorization ? { Authorization: authorization } : {},
    });

    expect(response.status, authorization).toBe(401);
    expect(Schema.decodeUnknownSync(OpenCodeUnauthorized)(await response.json())).toEqual(
      OpenCodeUnauthorized.make({ message: "Authentication required" }),
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  }

  expect(calls).toHaveLength(0);
});

/** Issued by `@opencode/server` 2.4.3's own `issueSession` for "brain-password"; expires in 2099. */
const OPENCODE_ISSUED_SESSION = "4073500800.USMfYz5Os1xLny5wkOdkiYU7ZGEc3iwYMhp1EsMJyZs";

test("a session token issued by OpenCode itself is accepted", async () => {
  const { calls, fetch } = brain();

  const response = await request("/api/info", fetch, {
    headers: { Authorization: basic(OPENCODE_ISSUED_SESSION) },
  });

  expect(response.status).toBe(200);
  expect(new URL(calls[0]!.url).searchParams.get("auth_token")).toBe(
    btoa(`opencode:${OPENCODE_ISSUED_SESSION}`),
  );
});

test("the password or a pairing session token is forwarded as auth_token with the Sprite bearer", async () => {
  const token = await sessionToken("brain-password", inAMonth());

  for (const [secret, init, path] of [
    ["brain-password", { headers: { Authorization: basic("brain-password") } }, "/api/session"],
    [token, { headers: { Authorization: basic(token) } }, "/api/session?limit=5"],
    // Like OpenCode, `auth_token` is accepted and wins over the header.
    [
      token,
      { headers: { Authorization: basic("wrong") } },
      `/api/session?auth_token=${btoa(`opencode:${token}`)}`,
    ],
  ] as const) {
    const { calls, fetch } = brain();

    const response = await request(path, fetch, {
      headers: {
        ...init.headers,
        Cookie: "opencode_session=browser",
        "X-Forwarded-For": "203.0.113.1",
        "Cf-Connecting-Ip": "203.0.113.1",
        Accept: "application/json",
      },
    });

    expect(response.status, path).toBe(200);
    const [call] = calls;
    const url = new URL(call!.url);
    expect(url.origin).toBe(env.BRAIN_ORIGIN);
    expect(url.pathname).toBe("/api/session");
    expect(url.searchParams.getAll("auth_token")).toEqual([btoa(`opencode:${secret}`)]);
    expect(call!.headers.get("Authorization")).toBe("Bearer proxy-only-relay-token");
    expect(call!.headers.get("Accept")).toBe("application/json");

    for (const header of [
      "Cookie",
      "X-Forwarded-For",
      "Cf-Connecting-Ip",
      "Cf-Access-Jwt-Assertion",
    ])
      expect(call!.headers.get(header), header).toBeNull();
  }
});

test("pairing redemption, ticketed terminals and preflights pass without the OpenCode credential", async () => {
  const { calls, fetch } = brain((call) =>
    call.headers.get("Upgrade") === "websocket"
      ? new Response(null, { status: 101, webSocket: new WebSocketPair()[0] })
      : Response.json({ token: "issued" }),
  );

  expect((await request("/auth/connect/pairing-code", fetch)).status).toBe(200);
  expect((await request("/api/session", fetch, { method: "OPTIONS" })).status).toBe(200);

  for (const path of [
    "/api/pty/pty_one/connect?ticket=t",
    "/api/experimental/persistent-pty/pty_one/connect?ticket=t",
  ])
    expect((await request(path, fetch, { headers: { Upgrade: "websocket" } })).status, path).toBe(
      101,
    );

  expect(calls.map((call) => new URL(call.url).searchParams.has("auth_token"))).toEqual([
    false,
    false,
    false,
    false,
  ]);

  // A ticket or code elsewhere is not an exemption.
  for (const [path, method] of [
    ["/api/session?ticket=t", "GET"],
    ["/api/pty/pty_one?ticket=t", "GET"],
    ["/auth/connect/pairing-code", "POST"],
    ["/auth/connect/a/b", "GET"],
    ["/api/pair", "POST"],
  ] as const)
    expect((await request(path, fetch, { method })).status, `${method} ${path}`).toBe(401);

  expect(calls).toHaveLength(4);
});

test("SSE delivers a chunk before the Brain stream ends and cancellation reaches it", async () => {
  let cancelled = false;

  const { fetch } = brain(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: server.connected\n\n"));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );

  const response = await request("/api/event", fetch, {
    headers: { Authorization: basic("brain-password") },
  });

  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: server.connected\n\n");
  expect(cancelled).toBe(false);
  await reader.cancel();
  expect(cancelled).toBe(true);
});

test("request bodies stream to the Brain, including bodyless mutations as empty streams", async () => {
  const bodies: string[] = [];

  const { fetch } = brain(async (call) => {
    bodies.push(await call.text());

    return new Response(null, { status: 204 });
  });

  const prompt = JSON.stringify({ parts: [{ type: "text", text: "hello" }] });

  for (const body of [
    prompt,
    new ReadableStream({
      start(controller) {
        controller.close();
      },
    }),
  ]) {
    const response = await request("/api/session/ses_one/prompt", fetch, {
      method: "POST",
      headers: { Authorization: basic("brain-password"), "Content-Type": "application/json" },
      body,
    });

    expect(response.status).toBe(204);
  }

  expect(bodies).toEqual([prompt, ""]);
});

test("Brain responses pass through without cookies and are never cacheable", async () => {
  const { fetch } = brain(
    () =>
      new Response('{"_tag":"NotFoundError"}', {
        status: 404,
        headers: { "Set-Cookie": "opencode_session=x", "Cache-Control": "max-age=60" },
      }),
  );

  const response = await request("/api/session/ses_missing", fetch, {
    headers: { Authorization: basic("brain-password") },
  });

  expect(response.status).toBe(404);
  expect(await response.text()).toBe('{"_tag":"NotFoundError"}');
  expect(response.headers.get("Set-Cookie")).toBeNull();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});

test("an unreachable Brain is a 502 that names no credential or private URL", async () => {
  const fetch: typeof globalThis.fetch = async () => {
    throw new Error(`fetch ${env.BRAIN_ORIGIN}/?auth_token=${btoa("opencode:brain-password")}`);
  };

  const response = await request("/api/info", fetch, {
    headers: { Authorization: basic("brain-password") },
  });

  expect(response.status).toBe(502);
  expect(await response.text()).toBe("Brain unavailable");
});

test("terminal WebSockets carry text, binary and close frames", async () => {
  const { calls, fetch } = brain(() => {
    const pair = new WebSocketPair();
    pair[1].binaryType = "arraybuffer";
    pair[1].accept();
    pair[1].addEventListener("message", (event) => pair[1].send(event.data));

    return new Response(null, {
      status: 101,
      webSocket: pair[0],
      headers: { "Set-Cookie": "private=secret" },
    });
  });

  const response = await request("/api/pty/pty_one/connect?ticket=fixture", fetch, {
    headers: { Upgrade: "websocket" },
  });

  expect(response.status).toBe(101);
  expect(response.headers.get("Set-Cookie")).toBeNull();
  expect(new URL(calls[0]!.url).searchParams.get("ticket")).toBe("fixture");
  expect(calls[0]!.headers.get("Authorization")).toBe("Bearer proxy-only-relay-token");
  const socket = response.webSocket!;
  socket.binaryType = "arraybuffer";
  socket.accept();

  const text = new Promise<MessageEvent>((resolve) =>
    socket.addEventListener("message", resolve, { once: true }),
  );

  socket.send("terminal input");
  expect((await text).data).toBe("terminal input");

  const binary = new Promise<MessageEvent>((resolve) =>
    socket.addEventListener("message", resolve, { once: true }),
  );

  socket.send(new Uint8Array([1, 2, 3]).buffer);
  expect(new Uint8Array((await binary).data)).toEqual(new Uint8Array([1, 2, 3]));

  const closed = new Promise<CloseEvent>((resolve) =>
    socket.addEventListener("close", resolve, { once: true }),
  );

  socket.close(1000, "done");
  expect((await closed).code).toBe(1000);
});

test("an unconfigured Brain binding is unavailable, not relayed", async () => {
  const { calls, fetch } = brain();

  const response = await handler(
    new Request("http://localhost/api/info", {
      headers: {
        "Cf-Access-Jwt-Assertion": await signTestJwt(),
        Authorization: basic("brain-password"),
      },
    }),
    // SAFETY: the fixture deliberately omits the Brain origin.
    Context.make(WorkerEnv, { ...env, BRAIN_ORIGIN: undefined } as Env).pipe(
      Context.add(FetchHttpClient.Fetch, fetch),
    ),
  );

  expect(response.status).toBe(503);
  expect(calls).toHaveLength(0);
});

test("the relay never falls back to the exec-capable recovery token", async () => {
  const { calls, fetch } = brain();

  const response = await handler(
    new Request("http://localhost/api/info", {
      headers: {
        "Cf-Access-Jwt-Assertion": await signTestJwt(),
        Authorization: basic("brain-password"),
      },
    }),
    // SAFETY: the fixture deliberately replaces the relay token with only the recovery token.
    Context.make(WorkerEnv, {
      ...env,
      BRAIN_RELAY_TOKEN: undefined,
      BRAIN_SPRITE_TOKEN: "exec-capable-token",
    } as Env).pipe(Context.add(FetchHttpClient.Fetch, fetch)),
  );

  expect(response.status).toBe(503);
  expect(calls).toHaveLength(0);
});
