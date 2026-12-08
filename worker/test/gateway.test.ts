import { Context, Schema } from "effect";
import { BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { Project } from "@opencode/schema/project";
import { AbsolutePath, RelativePath } from "@opencode/schema/schema";
import { Session } from "@opencode/schema/session";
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
    // SAFETY: these requests do not reach static assets.
    Context.make(WorkerEnv, env as Env).pipe(Context.add(FetchHttpClient.Fetch, fetch)),
  );
};

test("active Session state is an explicitly admitted read, not an arbitrary Session operation", async () => {
  const fetch: typeof globalThis.fetch = async () =>
    Response.json({ data: { ses_project: { type: "running" } } });

  const response = await request("/api/oc/api/session/active", fetch);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { ses_project: { type: "running" } } });
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(
    (
      await request("/api/oc/api/session/active", fetch, {
        method: "POST",
        headers: { Origin: "http://localhost", "X-Requested-With": "XMLHttpRequest" },
      })
    ).status,
  ).toBe(404);
});

test("relays only the allowed server-info route without browser credentials", async () => {
  const calls: Request[] = [];

  const response = await request("/api/oc/api/info", async (input, init) => {
    calls.push(new Request(input, init));

    return Response.json({ version: "2.1.2" }, { headers: { "Set-Cookie": "private=secret" } });
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: "2.1.2" });
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Set-Cookie")).toBeNull();
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const url = new URL(call.url);
  expect(url.origin).toBe("https://brain-fixture.sprites.app");
  expect(url.pathname).toBe("/api/info");
  expect(atob(url.searchParams.get("auth_token")!)).toBe("opencode:brain-password");
  expect(call.headers.get("Authorization")).toBe("Bearer restricted-brain-token");
  expect(call.headers.get("Cf-Access-Jwt-Assertion")).toBeNull();
  expect(call.redirect).toBe("manual");
});

test("Project shell requires Brain authorization and cannot override its execution directory", async () => {
  const calls: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    calls.push(call);

    if (new URL(call.url).pathname === "/api/rpc/brain.gateway/authorize") {
      const body = Schema.decodeUnknownSync(Schema.Struct({ input: BrainGatewayAuthorizeInput }))(
        await call.json(),
      );

      return Response.json({ output: { allowed: body.input.directory === "/projects/one" } });
    }

    return Response.json({ data: { id: "shell_one" } });
  };

  const shell = async (directory: string, cwd: string) =>
    request(`/api/oc/api/shell?location[directory]=${encodeURIComponent(directory)}`, fetch, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: JSON.stringify({ command: "printf sandbox", cwd }),
    });

  expect((await shell("/projects/one", "/projects/one")).status).toBe(200);
  expect((await shell("/srv/brain", "/srv/brain")).status).toBe(403);
  expect((await shell("/projects/one", "/srv/brain")).status).toBe(403);
  expect(calls.filter((call) => new URL(call.url).pathname === "/api/shell")).toHaveLength(1);

  const auth = calls.find(
    (call) => new URL(call.url).pathname === "/api/rpc/brain.gateway/authorize",
  )!;

  expect(new URL(auth.url).searchParams.get("location[directory]")).toBe("/srv/brain");
});

test("Session operations authorize the authoritative Session, not just the claimed directory", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);

    if (new URL(call.url).pathname === "/api/rpc/brain.gateway/authorize") {
      const { input: argument } = Schema.decodeUnknownSync(
        Schema.Struct({ input: BrainGatewayAuthorizeInput }),
      )(await call.json());

      return Response.json({
        output: {
          allowed: argument.directory === "/projects/one" && argument.sessionID === "ses_project",
        },
      });
    }

    forwarded.push(new URL(call.url).pathname);

    return Response.json({ data: { id: "ses_project" } });
  };

  for (const [id, status] of [
    ["ses_project", 200],
    ["ses_brain", 403],
  ]) {
    const response = await request(
      `/api/oc/api/session/${id}?location[directory]=/projects/one`,
      fetch,
    );

    expect(response.status).toBe(status);
  }

  expect(forwarded).toEqual(["/api/session/ses_project"]);
});

test("Project Pty creation permits the Sandbox shell, not caller-selected executables or environment", async () => {
  const forwarded: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);

    if (new URL(call.url).pathname.includes("/api/rpc/"))
      return Response.json({ output: { allowed: true } });
    forwarded.push(call);

    return Response.json({ data: { id: "pty_one" } });
  };

  for (const [body, status] of [
    [{ title: "Sandbox" }, 200],
    [{ command: "/bin/bash" }, 403],
    [{ args: ["-c", "evil"] }, 403],
    [{ env: { BRAIN_PASSWORD: "evil" } }, 403],
    [{ cwd: "/srv/brain" }, 403],
  ]) {
    const response = await request("/api/oc/api/pty?location[directory]=/projects/one", fetch, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(status);
  }

  expect(forwarded).toHaveLength(1);
  expect(await forwarded[0]!.json()).toEqual({ title: "Sandbox", cwd: "/projects/one" });
});

test("the Worker boundary preserves a verified Pty upgrade response", async () => {
  const response = await request(
    "/api/oc/api/pty/pty_one/connect?location[directory]=/projects/one",
    async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;

      if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });

      if (path === "/api/pty/pty_one")
        return Response.json({
          location: { directory: "/projects/one" },
          data: {
            id: "pty_one",
            command: "/bin/bash",
            args: [],
            cwd: "/projects/one",
            title: "Sandbox",
            status: "running",
            pid: 123,
          },
        });
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].addEventListener("message", () => pair[1].close(1000, "done"));

      return new Response(null, { status: 101, webSocket: pair[0] });
    },
    { headers: { Upgrade: "websocket", Origin: "http://localhost" } },
  );

  expect(response.status).toBe(101);
  expect(response.webSocket).not.toBeNull();
  response.webSocket!.accept();

  const closed = new Promise<CloseEvent>((resolve) =>
    response.webSocket!.addEventListener("close", resolve, { once: true }),
  );

  response.webSocket!.send("done");
  expect((await closed).code).toBe(1000);
});

test("a Project Session can be created, prompted and interrupted without moving execution to the Brain", async () => {
  const received: Array<{ path: string; body: Schema.Json }> = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const path = new URL(call.url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    received.push({ path, body: Schema.decodeUnknownSync(Schema.Json)(await call.json()) });

    return Response.json({ data: { id: "ses_project" } });
  };

  for (const [path, body] of [
    ["/api/session", { title: "Project Session" }],
    ["/api/session/ses_project/prompt", { text: "hello" }],
    ["/api/session/ses_project/interrupt", {}],
  ] as const) {
    const response = await request(`/api/oc${path}?location[directory]=/projects/one`, fetch, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(200);
  }

  expect(received[0]!.body).toEqual({
    title: "Project Session",
    location: { directory: "/projects/one" },
  });

  const rejected = await request("/api/oc/api/session?location[directory]=/projects/one", fetch, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
    body: JSON.stringify({ location: { directory: "/srv/brain" } }),
  });

  expect(rejected.status).toBe(403);

  // Deny-by-default: a client-chosen ID or parent Session, null or not, never reaches the Brain.
  for (const body of [
    { id: null, parentID: null, location: { directory: "/projects/one" } },
    { parentID: "ses_other_project", location: { directory: "/projects/one" } },
    { id: "ses_chosen", location: { directory: "/projects/one" } },
  ]) {
    const forbidden = await request(
      "/api/oc/api/session?location[directory]=/projects/one",
      fetch,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        body: JSON.stringify(body),
      },
    );

    expect(forbidden.status, JSON.stringify(body)).toBe(403);
  }

  expect(received).toHaveLength(3);
});

test("prompt file mentions can use this Working copy or inline data, never Brain files or another Project", async () => {
  let forwarded = 0;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    forwarded++;

    return Response.json({ data: { id: "ses_project" } });
  };

  for (const [uri, expected] of [
    ["file:///projects/one/src/main.ts", 200],
    ["file:///projects/one/src/main.ts?start=1&end=5", 200],
    ["data:text/plain;base64,aGVsbG8=", 200],
    ["file:///srv/brain/secret", 403],
    ["file:///projects/two/secret", 403],
    ["file:///projects/one/../../srv/brain/secret", 403],
    ["file:///projects/one/..%2F..%2Fsrv/brain/secret", 403],
    ["file://evil.test/projects/one/secret", 403],
    ["https://evil.test/secret", 403],
  ] as const) {
    const response = await request(
      "/api/oc/api/session/ses_project/prompt?location[directory]=/projects/one",
      fetch,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        body: JSON.stringify({ text: "read this", files: [{ uri }] }),
      },
    );

    expect(response.status, uri).toBe(expected);
  }

  expect(forwarded).toBe(3);
});

test("Files and Changes are Project-scoped and cannot read outside the Working copy", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    forwarded.push(path);

    return new Response("project contents");
  };

  for (const path of [
    "/api/fs/read/src/main.ts",
    "/api/fs/list?path=src",
    "/api/vcs/diff?mode=working",
    "/api/session/ses_project/diff",
  ]) {
    expect(
      (
        await request(
          `/api/oc${path}${path.includes("?") ? "&" : "?"}location[directory]=/projects/one`,
          fetch,
        )
      ).status,
    ).toBe(200);
  }

  for (const path of [
    "/api/fs/read/..%2Fsecret",
    "/api/fs/read/%2Fsrv%2Fbrain%2Fsecret",
    "/api/fs/list?path=../secret",
  ]) {
    expect(
      (
        await request(
          `/api/oc${path}${path.includes("?") ? "&" : "?"}location[directory]=/projects/one`,
          fetch,
        )
      ).status,
    ).toBe(403);
  }

  expect(forwarded).toHaveLength(4);
});

test("the Brain Task RPC is fixed to /srv/brain and other methods are denied", async () => {
  const calls: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    calls.push(call);

    return Response.json({ output: [] });
  };

  const response = await request("/api/brain/brain.task/holds", fetch, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
    body: '{"input":{}}',
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ output: [] });
  expect(new URL(calls[0]!.url).pathname).toBe("/api/rpc/brain.task/holds");
  expect(new URL(calls[0]!.url).searchParams.get("location[directory]")).toBe("/srv/brain");

  for (const path of [
    "/api/brain/brain.task/exec",
    "/api/brain/brain.gateway/authorize",
    "/api/oc/api/rpc/brain.task/holds",
    "/api/brain/brain.task/holds?location[directory]=/projects/one",
  ]) {
    expect(
      (
        await request(path, fetch, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
          body: '{"input":{}}',
        })
      ).status,
    ).toBe(404);
  }

  expect(calls).toHaveLength(1);
});

test("only named Config RPCs pass strict User request validation", async () => {
  const calls: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    calls.push(call);
    const method = new URL(call.url).pathname.split("/").at(-1);

    let output = {};

    switch (method) {
      case "status":
        output = { repos: [], errors: [] };
        break;
      case "blueprints":
        output = { names: [] };
        break;
      case "customizations":
        output = { plugins: [] };
        break;
      default:
        output = { ok: true };
    }

    return Response.json({ output });
  };

  const post = (method: string, input: Schema.Json) =>
    request(`/api/brain/brain.config/${method}`, fetch, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify({ input }),
    });

  for (const [method, input] of [
    ["status", {}],
    ["blueprints", {}],
    ["customizations", {}],
    ["sync", { kind: "skills" }],
    ["attach", { kind: "opencode", url: "https://github.com/org/repo.git" }],
  ] as const)
    expect((await post(method, input)).status, method).toBe(200);
  expect(calls).toHaveLength(5);

  for (const call of calls)
    expect(new URL(call.url).searchParams.get("location[directory]")).toBe("/srv/brain");

  for (const [method, input] of [
    ["attach", { kind: "skills", url: "https://token@github.com/org/repo" }],
    ["attach", { kind: "other", url: "https://github.com/org/repo" }],
    ["sync", { kind: "skills", extra: true }],
    ["status", { directory: "/tmp" }],
  ] as const)
    expect((await post(method, input)).status, method).toBe(400);
  expect((await post("recordKnownGood", {})).status).toBe(404);
  expect(calls).toHaveLength(5);
});

test("Secret RPC routes reject extra input and never echo values", async () => {
  const forwarded: string[] = [];
  const value = "local-secret-value";

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    forwarded.push(new URL(call.url).pathname);
    const method = new URL(call.url).pathname.split("/").at(-1);

    if (method === "authorize") return Response.json({ output: { allowed: true } });

    if (method === "list") return Response.json({ output: { names: ["API_KEY"] } });

    if (method === "tokenStatus")
      return Response.json({ output: { configured: false, handoff: "not-applied" } });

    return Response.json({ output: { ok: true } });
  };

  const post = (method: string, input: Schema.Json) =>
    request(`/api/brain/brain.secrets/${method}`, fetch, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify({ input }),
    });

  for (const [method, input] of [
    ["list", { directory: "/projects/one" }],
    ["set", { directory: "/projects/one", name: "API_KEY", value }],
    ["remove", { directory: "/projects/one", name: "API_KEY" }],
    ["tokenStatus", {}],
    ["replaceToken", { value, expiresAt: "2030-01-01T00:00:00.000Z" }],
  ] as const) {
    const response = await post(method, input);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(value);
  }

  expect((await post("set", { name: "API_KEY", value, extra: true })).status).toBe(400);
  expect((await post("list", {})).status).toBe(400);
  expect((await post("list", { directory: "../other" })).status).toBe(403);
  expect((await post("get", { name: "API_KEY" })).status).toBe(404);
  expect(forwarded).toHaveLength(8);
});

test("Project Secret calls fail closed without Project authorization or scope", async () => {
  const calls: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const pathname = new URL(call.url).pathname;
    calls.push(pathname);

    expect(pathname).toBe("/api/rpc/brain.gateway/authorize");

    return Response.json({ output: { allowed: false } });
  };

  const post = (method: string, input: Schema.Json) =>
    request(`/api/brain/brain.secrets/${method}`, fetch, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: JSON.stringify({ input }),
    });

  for (const [method, input] of [
    ["list", {}],
    ["set", { name: "API_KEY", value: "local-test-key" }],
    ["remove", { name: "API_KEY" }],
  ] as const) {
    expect((await post(method, input)).status).toBe(400);

    for (const directory of ["/projects/denied", "/srv/brain", "/home/sprite/.config/opencode"])
      expect((await post(method, { ...input, directory })).status).toBe(403);
  }

  expect((await post("tokenStatus", { directory: "/projects/one" })).status).toBe(400);
  expect(
    (
      await post("replaceToken", {
        directory: "/projects/one",
        value: "local-test-key",
        expiresAt: "2030-01-01T00:00:00.000Z",
      })
    ).status,
  ).toBe(400);
  expect(calls).toHaveLength(9);
});

test("cross-origin mutations and WebSocket handshakes are refused before contacting the Brain", async () => {
  let calls = 0;

  const fetch: typeof globalThis.fetch = async () => {
    calls++;

    return Response.json({ output: [] });
  };

  for (const [origin, marker] of [
    [undefined, undefined],
    ["https://evil.test", undefined],
    ["https://evil.test", "XMLHttpRequest"],
    // Only Access's documented AJAX value is a fetch marker.
    [undefined, "remote-opencode"],
  ]) {
    const headers = new Headers({ "Content-Type": "application/json" });

    if (origin) headers.set("Origin", origin);

    if (marker) headers.set("X-Requested-With", marker);
    expect(
      (
        await request("/api/brain/brain.task/holds", fetch, {
          method: "POST",
          headers,
          body: '{"input":{}}',
        })
      ).status,
    ).toBe(403);
  }

  expect(
    (
      await request("/api/oc/api/pty/pty_one/connect?location[directory]=/projects/one", fetch, {
        headers: { Upgrade: "websocket", Origin: "https://evil.test" },
      })
    ).status,
  ).toBe(403);
  expect(calls).toBe(0);
});

test("waiting Session replies and a staged revert stay scoped to that Session", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    forwarded.push(path);

    return new Response(null, { status: 204 });
  };

  for (const [path, body] of [
    ["permission/per_one/reply", { decision: "once" }],
    ["form/form_one/reply", { answer: { values: { choice: "yes" } } }],
    ["revert/stage", { messageID: "msg_one", files: ["src/main.ts"] }],
    ["revert/commit", {}],
  ] as const) {
    expect(
      (
        await request(
          `/api/oc/api/session/ses_project/${path}?location[directory]=/projects/one`,
          fetch,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify(body),
          },
        )
      ).status,
    ).toBe(204);
  }

  expect(forwarded).toHaveLength(4);
});

test("Project browsing exposes the Session slice but not server administration or later features", async () => {
  let calls = 0;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    calls++;

    return Response.json({ data: [] });
  };

  for (const path of [
    "/api/project",
    "/api/model",
    "/api/agent",
    "/api/session",
    "/api/session/ses_project/message",
    "/api/session/ses_project/form",
    "/api/session/ses_project/permission",
    "/api/fs/find?query=main",
    "/api/vcs/status",
  ]) {
    const global = path === "/api/project";

    const query = global
      ? ""
      : `${path.includes("?") ? "&" : "?"}location[directory]=/projects/one`;

    expect((await request(`/api/oc${path}${query}`, fetch)).status, path).toBe(200);
  }

  for (const path of [
    "/api/debug/location",
    "/api/credential",
    "/api/config",
    "/api/pair",
    "/api/experimental/persistent-pty/handoff",
    "/api/rpc/evil/exec",
    "/api/unknown",
  ]) {
    expect((await request(`/api/oc${path}`, fetch)).status, path).toBe(404);
  }

  expect(calls).toBe(9);
});

test("Pty resize, connection tickets and removal require a terminal belonging to the selected Working copy", async () => {
  const forwarded: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const path = new URL(call.url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });

    if (call.method === "GET")
      return Response.json({
        location: { directory: "/projects/one" },
        data: {
          id: path.endsWith("pty_brain") ? "pty_brain" : "pty_one",
          command: "/bin/bash",
          args: [],
          cwd: path.endsWith("pty_brain") ? "/srv/brain" : "/projects/one",
          title: "Sandbox",
          status: "running",
          pid: 123,
        },
      });
    forwarded.push(call);

    return new Response(null, { status: 204 });
  };

  for (const [method, suffix, body] of [
    ["PUT", "", { size: { rows: 24, cols: 80 } }],
    ["POST", "/connect-token", {}],
    ["DELETE", "", {}],
  ] as const) {
    for (const [id, expected] of [
      ["pty_one", 204],
      ["pty_brain", 403],
    ]) {
      const response = await request(
        `/api/oc/api/pty/${id}${suffix}?location[directory]=/projects/one`,
        fetch,
        {
          method,
          headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
          body: JSON.stringify(body),
        },
      );

      expect(response.status).toBe(expected);
    }
  }

  expect(forwarded).toHaveLength(3);
  const ticket = forwarded.find((call) => new URL(call.url).pathname.endsWith("connect-token"))!;
  expect(ticket.headers.get("x-opencode-ticket")).toBe("1");
  expect(ticket.headers.get("Origin")).toBe("https://brain-fixture.sprites.app");
});

// A deployed Worker sees a browser's bodyless mutation as a zero-byte stream, not a null body.
const emptyBody = () =>
  new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });

test("bodyless mutations arriving as an empty stream reach the owned handle without a Content-Type", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const path = new URL(call.url).pathname;

    if (path === "/api/rpc/brain.gateway/authorize") {
      const { input: argument } = Schema.decodeUnknownSync(
        Schema.Struct({ input: BrainGatewayAuthorizeInput }),
      )(await call.json());

      return Response.json({
        output: {
          allowed:
            argument.directory === "/projects/one" &&
            (argument.sessionID === undefined || argument.sessionID === "ses_project"),
        },
      });
    }

    if (path.includes("/api/rpc/")) return Response.json({ output: [] });
    const id = path.split("/")[3] ?? "";
    const cwd = id.endsWith("_brain") ? "/srv/brain" : "/projects/one";

    if (call.method === "GET" && path.startsWith("/api/pty/"))
      return Response.json({
        location: { directory: "/projects/one" },
        data: {
          id,
          command: "/bin/bash",
          args: [],
          cwd,
          title: "Sandbox",
          status: "running",
          pid: 1,
        },
      });

    if (call.method === "GET" && path.startsWith("/api/shell/"))
      return Response.json({
        location: { directory: "/projects/one" },
        data: shellInfo(id, cwd),
      });
    forwarded.push(`${call.method} ${path} ${await call.text()}`);

    return new Response(null, { status: 204 });
  };

  const send = (path: string, method: string, headers: Record<string, string> = {}) =>
    request(`/api/oc${path}?location[directory]=/projects/one`, fetch, {
      method,
      headers: { "X-Requested-With": "XMLHttpRequest", ...headers },
      body: emptyBody(),
    });

  const json = { "Content-Type": "application/json" };

  for (const [path, method, headers, expected] of [
    ["/api/pty/pty_one", "DELETE", json, 204],
    ["/api/pty/pty_one", "DELETE", {}, 204],
    ["/api/pty/pty_one/connect-token", "POST", {}, 204],
    ["/api/session/ses_project/interrupt", "POST", {}, 204],
    ["/api/shell/sh_one", "DELETE", json, 204],
    // An empty body never widens ownership or authorization.
    ["/api/pty/pty_brain", "DELETE", {}, 403],
    ["/api/shell/sh_brain", "DELETE", {}, 403],
    ["/api/session/ses_brain/interrupt", "POST", {}, 403],
  ] as const)
    expect((await send(path, method, headers)).status, `${method} ${path}`).toBe(expected);

  expect(forwarded).toEqual([
    "DELETE /api/pty/pty_one {}",
    "DELETE /api/pty/pty_one {}",
    "POST /api/pty/pty_one/connect-token {}",
    "POST /api/session/ses_project/interrupt {}",
    "DELETE /api/shell/sh_one {}",
  ]);

  // The Brain Task RPC still needs its `input` envelope.
  expect(
    (
      await request("/api/brain/brain.task/holds", fetch, {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest" },
        body: emptyBody(),
      })
    ).status,
  ).toBe(400);
});

test("non-empty bodies still need bounded JSON objects with the route's keys", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const path = new URL(call.url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    forwarded.push(`${call.method} ${path}`);

    return Response.json({ data: { id: "pty_one" } });
  };

  const create = (body: BodyInit, headers: Record<string, string> = {}) =>
    request("/api/oc/api/pty?location[directory]=/projects/one", fetch, {
      method: "POST",
      headers: { "X-Requested-With": "XMLHttpRequest", ...headers },
      body,
    });

  const json = { "Content-Type": "application/json" };

  const failing = new ReadableStream<Uint8Array>({
    start: (controller) => controller.error(new Error("client went away")),
  });

  for (const [label, body, headers, expected] of [
    ["no Content-Type", '{"title":"t"}', {}, 400],
    ["text/plain", '{"title":"t"}', { "Content-Type": "text/plain" }, 400],
    ["whitespace", " ", json, 400],
    ["not JSON", "not json", json, 400],
    ["array", "[]", json, 400],
    ["unknown key", '{"command":"/bin/sh"}', json, 403],
    ["Brain cwd", '{"cwd":"/srv/brain"}', json, 403],
    ["over 1 MiB", `{"title":"${"x".repeat(1_048_576)}"}`, json, 413],
    ["stream error", failing, json, 400],
  ] as const)
    expect((await create(body, headers)).status, label).toBe(expected);

  expect(forwarded).toEqual([]);
  expect((await create('{"title":"t"}', json)).status).toBe(200);
  expect((await create(emptyBody())).status).toBe(200);
  expect(forwarded).toEqual(["POST /api/pty", "POST /api/pty"]);
});

test("Pty discovery hides Brain terminals even when they exist in a Project Location", async () => {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });

    const terminal = (id: string, cwd: string) => ({
      id,
      command: "/bin/bash",
      args: [],
      cwd,
      title: "Terminal",
      status: "running",
      pid: 123,
    });

    return Response.json({
      location: { directory: "/projects/one" },
      data: [terminal("pty_one", "/projects/one"), terminal("pty_brain", "/srv/brain")],
    });
  };

  const response = await request("/api/oc/api/pty?location[directory]=/projects/one", fetch);
  expect(response.status).toBe(200);

  const body = Schema.decodeUnknownSync(
    Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  )(await response.json());

  expect(body.data.map((entry) => entry.id)).toEqual(["pty_one"]);
});

test("model and agent choices change a Project Session without enabling relocation or credential APIs", async () => {
  let forwarded = 0;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;

    if (path.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    forwarded++;

    return new Response(null, { status: 204 });
  };

  for (const [action, body] of [
    ["agent", { agent: "build" }],
    ["model", { model: { providerID: "fixture", modelID: "offline" } }],
  ] as const) {
    expect(
      (
        await request(
          `/api/oc/api/session/ses_project/${action}?location[directory]=/projects/one`,
          fetch,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify(body),
          },
        )
      ).status,
    ).toBe(204);
  }

  expect(
    (
      await request(
        "/api/oc/api/session/ses_project/move?location[directory]=/projects/one",
        fetch,
        {
          method: "POST",
          headers: { "X-Requested-With": "XMLHttpRequest" },
        },
      )
    ).status,
  ).toBe(404);
  expect(forwarded).toBe(2);
});

test("SSE delivers a chunk before the Brain stream ends and cancellation reaches it", async () => {
  let ended = false;
  let cancelled = false;

  const response = await request(
    "/api/oc/api/event",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: server.connected\n\n"));
          },
          cancel() {
            cancelled = true;
            ended = true;
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: server.connected\n\n");
  expect(ended).toBe(false);
  await reader.cancel();
  expect(cancelled).toBe(true);
});

test("upstream failures discard private URLs and credentials while preserving actionable client statuses", async () => {
  for (const [upstream, expected] of [
    [302, 502],
    [401, 502],
    [403, 502],
    [500, 502],
    [400, 400],
    [404, 404],
    [409, 409],
    [429, 429],
  ]) {
    let calls = 0;

    const response = await request("/api/oc/api/info", async () => {
      calls++;

      return new Response("restricted-brain-token brain-password auth_token", {
        status: upstream!,
        headers: {
          Location: "https://evil.test/?auth_token=secret",
          "Set-Cookie": "private=secret",
        },
      });
    });

    expect(response.status).toBe(expected);
    expect(await response.text()).not.toMatch(/restricted-brain-token|brain-password|auth_token/);
    expect(response.headers.get("Location")).toBeNull();
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(calls).toBe(1);
  }
});

test("a reconnect after a transient Brain failure starts a fresh unbuffered stream", async () => {
  let calls = 0;

  const fetch: typeof globalThis.fetch = async () => {
    calls++;

    return calls === 1
      ? new Response("restarting", { status: 503 })
      : new Response("data: server.connected\n\n", {
          headers: { "Content-Type": "text/event-stream" },
        });
  };

  expect((await request("/api/oc/api/event", fetch)).status).toBe(502);
  const connected = await request("/api/oc/api/event", fetch);
  expect(connected.status).toBe(200);
  expect(await connected.text()).toBe("data: server.connected\n\n");
  expect(calls).toBe(2);
});

test("Sign-in returns to a local destination, never an external URL or protected path", async () => {
  let calls = 0;

  for (const [destination, expected] of [
    ["/projects/one/sessions/ses_one", "/projects/one/sessions/ses_one"],
    ["https://evil.test", "/"],
    ["//evil.test", "/"],
    ["/\\evil.test", "/"],
    ["/api/oc/api/info", "/"],
    ["/auth/login", "/"],
  ]) {
    const response = await request(
      `/auth/login?returnTo=${encodeURIComponent(destination!)}`,
      async () => {
        calls++;

        return new Response("must not be called");
      },
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(expected);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  }

  expect(calls).toBe(0);
});

const shellInfo = (id: string, cwd: string, status = "running") => ({
  id,
  status,
  command: "printf sandbox",
  cwd,
  shell: "/bin/bash",
  file: `/data/shell/${id}.out`,
  metadata: {},
  time: { started: 1 },
});

test("Project shells can be listed, read, paged and stopped only when they run in the selected Working copy", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);

    if (url.pathname === "/api/rpc/brain.gateway/authorize") {
      const body = Schema.decodeUnknownSync(Schema.Struct({ input: BrainGatewayAuthorizeInput }))(
        await call.json(),
      );

      return Response.json({ output: { allowed: body.input.directory === "/projects/one" } });
    }

    expect(url.searchParams.get("location[directory]")).toBe("/projects/one");
    forwarded.push(`${call.method} ${url.pathname}`);

    if (url.pathname.endsWith("/output")) {
      expect(url.searchParams.get("cursor")).toBe("0");
      expect(url.searchParams.get("limit")).toBe(url.pathname.includes("sh_one") ? "4096" : null);
    }

    const location = { directory: "/projects/one" };

    if (url.pathname === "/api/shell")
      return Response.json({
        location,
        data: [shellInfo("sh_one", "/projects/one"), shellInfo("sh_brain", "/srv/brain")],
      });

    const id = url.pathname.split("/")[3]!;
    const cwd = id === "sh_brain" ? "/srv/brain" : "/projects/one";

    if (call.method === "DELETE") return new Response(null, { status: 204 });

    if (url.pathname.endsWith("/output"))
      return Response.json({
        location,
        data: { output: "sandbox", cursor: 7, size: 7, truncated: false },
      });

    return Response.json({ location, data: shellInfo(id, cwd, "exited") });
  };

  const send = (path: string, method = "GET", directory = "/projects/one") =>
    request(
      `/api/oc${path}${path.includes("?") ? "&" : "?"}location[directory]=${directory}`,
      fetch,
      { method, headers: { "X-Requested-With": "XMLHttpRequest" } },
    );

  const listed = await send("/api/shell");
  expect(listed.status).toBe(200);

  expect(
    Schema.decodeUnknownSync(
      Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
    )(await listed.json()).data.map((shell) => shell.id),
  ).toEqual(["sh_one"]);

  const status = await send("/api/shell/sh_one");
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({ data: { id: "sh_one", status: "exited" } });

  const output = await send("/api/shell/sh_one/output?cursor=0&limit=4096");
  expect(output.status).toBe(200);
  expect(await output.json()).toMatchObject({ data: { output: "sandbox", cursor: 7 } });
  expect((await send("/api/shell/sh_one", "DELETE")).status).toBe(204);

  for (const [path, method] of [
    ["/api/shell/sh_brain", "GET"],
    ["/api/shell/sh_brain/output?cursor=0", "GET"],
    ["/api/shell/sh_brain", "DELETE"],
  ] as const)
    expect((await send(path, method)).status, `${method} ${path}`).toBe(403);

  for (const path of ["/api/shell", "/api/shell/sh_one", "/api/shell/sh_one/output"])
    expect((await send(path, "GET", "/srv/brain")).status, path).toBe(403);

  for (const path of [
    "/api/shell/pty_one",
    "/api/shell/sh_one/output?cursor=-1",
    "/api/shell/sh_one/output?limit=many",
    "/api/shell/sh_one/output?offset=0",
  ])
    expect((await send(path)).status, path).toBe(400);

  expect(forwarded).toEqual([
    "GET /api/shell",
    "GET /api/shell/sh_one",
    "GET /api/shell/sh_one",
    "GET /api/shell/sh_one/output",
    "GET /api/shell/sh_one",
    "DELETE /api/shell/sh_one",
    "GET /api/shell/sh_brain",
    "GET /api/shell/sh_brain",
    "GET /api/shell/sh_brain",
  ]);
});

test("Session pages continue only with a cursor scoped to exactly the selected Working copy", async () => {
  const forwarded: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(new Request(input, init).url);

    if (url.pathname.includes("/api/rpc/")) return Response.json({ output: { allowed: true } });
    forwarded.push(url.searchParams.get("cursor") ?? "");

    return Response.json({ data: [], cursor: {} });
  };

  const anchor = { id: Session.ID.make("ses_one"), time: 1, direction: "next" } as const;
  const directory = (value: string) => AbsolutePath.make(value);

  const list = (value: string) =>
    request(
      `/api/oc/api/session?cursor=${encodeURIComponent(value)}&location[directory]=/projects/one`,
      fetch,
    );

  const own = Session.ListCursor.make({ directory: directory("/projects/one"), anchor });
  expect((await list(own)).status).toBe(200);

  for (const [value, expected] of [
    [Session.ListCursor.make({ directory: directory("/projects/two"), anchor }), 403],
    [Session.ListCursor.make({ directory: directory("/srv/brain"), anchor }), 403],
    [Session.ListCursor.make({ project: Project.ID.make("prj_one"), anchor }), 403],
    [
      Session.ListCursor.make({
        project: Project.ID.make("prj_one"),
        subpath: RelativePath.make("src"),
        anchor,
      }),
      403,
    ],
    [Session.ListCursor.make({ anchor }), 403],
    ["not-a-cursor!", 400],
    [btoa('{"directory":"/projects/one"}'), 400],
  ] as const)
    expect((await list(value)).status, value).toBe(expected);

  expect(forwarded).toEqual([own]);
});
