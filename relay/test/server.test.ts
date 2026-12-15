import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import * as net from "node:net";
import { Option } from "effect";
import { afterEach, expect, test } from "vite-plus/test";
import { relaySettings } from "../src/relay-policy.ts";
import { createRelayServer } from "../src/server.ts";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

const settings = relaySettings({
  BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
  BRAIN_RELAY_TOKEN: "proxy-only-relay-token",
  BRAIN_PASSWORD: "brain-password",
  TAILNET_OWNER: "owner@example.test",
});

const owner = { "Tailscale-User-Login": "owner@example.test" };
const password = { Authorization: `Basic ${btoa("opencode:brain-password")}` };

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const listen = async (server: http.Server) => {
  const sockets = new Set<Socket>();

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  );

  // SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe name or null.
  return (server.address() as AddressInfo).port;
};

/** A fake Brain plus the relay in front of it; `upstream` handles what the relay forwards. */
const relayTo = async (upstream?: http.RequestListener, onUpgrade?: (socket: Socket) => void) => {
  const seen: Seen[] = [];
  const logs: string[] = [];
  let upstreamPort = 1;

  if (upstream) {
    const brain = http.createServer((request, response) => {
      const chunks: Buffer[] = [];

      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen.push({
          method: request.method ?? "",
          url: request.url ?? "",
          headers: request.headers,
          body: Buffer.concat(chunks).toString(),
        });
        upstream(request, response);
      });
    });

    brain.on("upgrade", (request, socket: Socket) => {
      seen.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: "",
      });
      onUpgrade?.(socket);
    });
    upstreamPort = await listen(brain);
  }

  const relay = createRelayServer({
    settings,
    log: (line) => logs.push(line),
    upstream: { hostname: "127.0.0.1", port: upstreamPort },
  });

  const port = await listen(relay);
  const origin = `http://127.0.0.1:${port}`;

  return { origin, port, seen, logs };
};

test("a caller without Serve's identity is refused without reaching the Brain", async () => {
  const { origin, seen } = await relayTo((_request, response) => response.end("brain"));

  for (const headers of [
    password,
    { ...password, "Tailscale-User-Login": "someone@example.test" },
  ]) {
    const response = await fetch(`${origin}/api/session`, { headers });

    expect(response.status).toBe(401);
  }

  expect(seen).toEqual([]);
});

test("the owner's request goes to the Brain with the credential moved and identity headers dropped", async () => {
  const { origin, seen, logs } = await relayTo((_request, response) => {
    response.writeHead(201, {
      "Content-Type": "application/json",
      "Set-Cookie": "brain=1",
      "Cache-Control": "max-age=60",
    });
    response.end('{"ok":true}');
  });

  const response = await fetch(`${origin}/api/session?directory=%2Fsrv`, {
    method: "POST",
    headers: { ...owner, ...password, "Tailscale-User-Name": "Owner", Cookie: "c=1" },
    body: "hello brain",
  });

  expect(response.status).toBe(201);
  expect(await response.text()).toBe('{"ok":true}');
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");

  const [request] = seen;

  expect(request?.method).toBe("POST");
  expect(request?.body).toBe("hello brain");
  expect(request?.headers.host).toBe("brain-fixture.sprites.app");
  expect(request?.headers.authorization).toBe("Bearer proxy-only-relay-token");
  expect(request?.headers["tailscale-user-login"]).toBeUndefined();
  expect(request?.headers["tailscale-user-name"]).toBeUndefined();
  expect(request?.headers.cookie).toBeUndefined();

  const url = new URL(request?.url ?? "", "https://brain-fixture.sprites.app");

  expect(url.pathname).toBe("/api/session");
  expect(url.searchParams.get("directory")).toBe("/srv");
  expect(url.searchParams.get("auth_token")).toBe(btoa("opencode:brain-password"));
  expect(logs).toContain(logs.find((line) => line.startsWith("proxy: POST /api/session 201")));
  expect(logs.join("\n")).not.toContain("auth_token");
});

const pairingBrain: http.RequestListener = (_request, response) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ code: "abc_DEF-123", expires_in: 300 }));
};

test("the owner's phone /pair redirects into the app with a code the relay got from the Brain", async () => {
  const { origin, seen, logs } = await relayTo(pairingBrain);

  const response = await fetch(`${origin}/pair`, {
    headers: {
      ...owner,
      "User-Agent":
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
    },
    redirect: "manual",
  });

  expect(response.status).toBe(302);
  expect(response.headers.get("cache-control")).toBe("no-store");

  const link = new URL(response.headers.get("location") ?? "");

  expect(`${link.protocol}//${link.host}`).toBe("opencode-ios://pair");
  expect(link.searchParams.get("code")).toBe("abc_DEF-123");
  // Serve terminates HTTPS, so the node's origin is the Host header over https.
  expect(link.searchParams.get("url")).toBe(origin.replace("http:", "https:"));

  const [request] = seen;

  expect(request?.method).toBe("POST");
  expect(request?.headers.authorization).toBe("Bearer proxy-only-relay-token");
  expect(request?.headers["tailscale-user-login"]).toBeUndefined();

  const url = new URL(request?.url ?? "", "https://brain-fixture.sprites.app");

  expect(url.pathname).toBe("/api/pair");
  expect(url.searchParams.get("auth_token")).toBe(btoa("opencode:brain-password"));
  expect(logs.find((line) => line.startsWith("proxy: GET /pair 302"))).toBeDefined();
  expect(logs.join("\n")).not.toContain("abc_DEF-123");
});

test("the owner's desktop /pair gets a page with the link to paste into the desktop app", async () => {
  const { origin, seen, logs } = await relayTo(pairingBrain);

  const response = await fetch(`${origin}/pair`, {
    headers: {
      ...owner,
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
    },
    redirect: "manual",
  });

  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toContain(
    `value="${origin.replace("http:", "https:")}/auth/connect/abc_DEF-123"`,
  );
  // Showing the page spends nothing: the Brain only minted the code.
  expect(seen.map((request) => new URL(request.url, "https://brain").pathname)).toEqual([
    "/api/pair",
  ]);
  expect(logs.find((line) => line.startsWith("proxy: GET /pair 200"))).toBeDefined();
  expect(logs.join("\n")).not.toContain("abc_DEF-123");
});

test("/pair is a bare 502 when the Brain refuses or is unreachable", async () => {
  const refusing = await relayTo((_request, response) => {
    response.writeHead(401, { "Content-Type": "application/json" });
    response.end('{"_tag":"UnauthorizedError","message":"Authentication required"}');
  });

  const refused = await fetch(`${refusing.origin}/pair`, { headers: owner, redirect: "manual" });

  expect(refused.status).toBe(502);
  expect(await refused.text()).toBe("Pairing failed");

  const unreachable = await relayTo();
  const down = await fetch(`${unreachable.origin}/pair`, { headers: owner, redirect: "manual" });

  expect(down.status).toBe(502);

  const stranger = await fetch(`${refusing.origin}/pair`, { redirect: "manual" });

  expect(stranger.status).toBe(401);
  expect(refusing.seen).toHaveLength(1);
});

test("server-sent events reach the client as the Brain sends them", async () => {
  let finish = () => {};

  const { origin } = await relayTo((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write("data: first\n\n");
    finish = () => response.end("data: last\n\n");
  });

  const response = await fetch(`${origin}/api/event`, { headers: { ...owner, ...password } });
  const reader = response.body!.getReader();
  const { value } = await reader.read();

  expect(new TextDecoder().decode(value)).toBe("data: first\n\n");
  finish();
  const rest = await reader.read();

  expect(new TextDecoder().decode(rest.value)).toBe("data: last\n\n");
});

/** Sends a raw upgrade request to the relay and returns the socket and what it has read so far. */
const rawUpgrade = (port: number, headers: Record<string, string>) =>
  new Promise<{ socket: Socket; received: () => string }>((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(
        [
          "GET /api/pty/abc/connect HTTP/1.1",
          "Host: opencode.tailnet.ts.net",
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version: 13",
          ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
          "",
          "",
        ].join("\r\n"),
      );
      resolve({ socket, received: () => data });
    });

    let data = "";

    socket.on("data", (chunk: Buffer) => (data += chunk.toString()));
  });

const until = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
};

test("a WebSocket upgrade is spliced through in both directions", async () => {
  const { port, seen } = await relayTo(
    (_request, response) => response.end(),
    (socket) => {
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nhello",
      );
      socket.on("data", (chunk: Buffer) => socket.write(`echo:${chunk.toString()}`));
    },
  );

  const { socket, received } = await rawUpgrade(port, { ...owner, ...password });
  closers.push(async () => void socket.destroy());

  await until(() => received().includes("hello"));
  expect(received()).toMatch(/^HTTP\/1\.1 101 /);
  socket.write("ping");
  await until(() => received().includes("echo:ping"));
  expect(received()).toContain("echo:ping");
  expect(seen[0]?.headers.authorization).toBe("Bearer proxy-only-relay-token");
  expect(seen[0]?.headers.upgrade).toBe("websocket");
});

test("a refused upgrade gets the policy's answer and never reaches the Brain", async () => {
  const { port, seen } = await relayTo((_request, response) => response.end());
  const { socket, received } = await rawUpgrade(port, password);
  closers.push(async () => void socket.destroy());

  await until(() => received().includes("Unauthorized"));
  expect(received()).toMatch(/^HTTP\/1\.1 401 /);
  expect(seen).toEqual([]);
});

test("an unreachable Brain is a bare 502", async () => {
  const { origin } = await relayTo();
  const response = await fetch(`${origin}/api/session`, { headers: { ...owner, ...password } });

  expect(response.status).toBe(502);
  expect(await response.text()).toBe("Brain unavailable");
});

test("without settings every request is a 503", async () => {
  const relay = createRelayServer({ settings: Option.none(), log: () => {} });
  const port = await listen(relay);

  const response = await fetch(`http://127.0.0.1:${port}/api/session`, {
    headers: { ...owner, ...password },
  });

  expect(response.status).toBe(503);
});

/** Resolves with `value`, or with "timed out" after `ms`. */
const within = <A>(promise: Promise<A>, ms: number) =>
  Promise.race([
    promise,
    new Promise<"timed out">((resolve) => setTimeout(() => resolve("timed out"), ms)),
  ]);

test("a Brain response that breaks off mid-stream ends the client's response", async () => {
  let breakOff = () => {};

  const { origin } = await relayTo((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write("data: first\n\n");
    breakOff = () => response.socket?.destroy();
  });

  const response = await fetch(`${origin}/api/event`, { headers: { ...owner, ...password } });
  const reader = response.body!.getReader();

  await reader.read();
  breakOff();

  const ended = await within(
    reader.read().then(
      ({ done }) => (done ? "ended" : "more data"),
      () => "errored",
    ),
    3000,
  );

  expect(ended).not.toBe("timed out");
});

test("a client that hangs up during the Brain's handshake leaves no upstream connection", async () => {
  let brainSocket: Socket | undefined;
  let brainClosed = false;

  const { port } = await relayTo(
    (_request, response) => response.end(),
    (socket) => {
      brainSocket = socket;
      // The relay hanging up arrives as `end`; the fake's half-open socket closes only later.
      socket.on("end", () => (brainClosed = true));
      // An upgraded socket starts paused, and a paused socket reports nothing.
      socket.resume();
    },
  );

  const { socket } = await rawUpgrade(port, { ...owner, ...password });

  await until(() => brainSocket !== undefined);
  socket.destroy();
  await until(() => brainClosed);
  expect(brainClosed).toBe(true);
});
