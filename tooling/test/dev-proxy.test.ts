import { createServer as httpServer } from "node:http";
import { request as httpRequest } from "node:http";
import { createHash } from "node:crypto";
import { Predicate } from "effect";
import { createServer } from "vite";
import { expect, test } from "vite-plus/test";
import { createLocalJWKSet, jwtVerify } from "jose";
import { devGatewayProxy } from "../dev-proxy.ts";
import { localJwks, localIssuer, localAudience } from "../local-auth.ts";

test("the frontend dev origin forwards API calls with a valid local identity instead of a Svelte 404", async () => {
  let receivedToken = "";

  const gateway = httpServer((request, response) => {
    receivedToken = String(request.headers["cf-access-jwt-assertion"] ?? "");
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ version: "2.1.2" }));
  });

  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const address = gateway.address();

  if (!address || Predicate.isString(address)) throw new Error("Missing gateway port");

  const vite = await createServer({
    configFile: false,
    appType: "custom",
    plugins: [devGatewayProxy(`http://127.0.0.1:${address.port}`)],
    server: { host: "127.0.0.1", port: 0 },
  });

  try {
    await vite.listen();
    const url = vite.resolvedUrls?.local[0];

    if (!url) throw new Error("Missing frontend dev URL");
    const response = await fetch(new URL("/api/oc/api/info", url));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: "2.1.2" });

    const verified = await jwtVerify(receivedToken, createLocalJWKSet(localJwks), {
      issuer: localIssuer,
      audience: localAudience,
    });

    expect(verified.payload.sub).toBe("local-user");
  } finally {
    await vite.close();
    await new Promise<void>((resolve, reject) =>
      gateway.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("the dev proxy refuses cross-origin and non-loopback hosts and never trusts a caller-supplied identity", async () => {
  let calls = 0;
  let token = "";

  const gateway = httpServer((request, response) => {
    calls++;
    token = String(request.headers["cf-access-jwt-assertion"] ?? "");
    response.end("ok");
  });

  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const address = gateway.address();

  if (!address || Predicate.isString(address)) throw new Error("Missing gateway port");

  const vite = await createServer({
    configFile: false,
    appType: "custom",
    plugins: [devGatewayProxy(`http://127.0.0.1:${address.port}`)],
    server: { host: "127.0.0.1", port: 0 },
  });

  try {
    await vite.listen();
    const url = vite.resolvedUrls?.local[0];

    if (!url) throw new Error("Missing frontend dev URL");
    const api = new URL("/api/oc/api/info", url);
    expect((await fetch(api, { headers: { Origin: "https://untrusted.example" } })).status).toBe(
      403,
    );
    expect((await fetch(api, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);

    const foreignHostStatus = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(api, { headers: { Host: "untrusted.example" } }, (response) => {
        resolve(response.statusCode ?? 0);
        response.resume();
      });

      request.on("error", reject);
      request.end();
    });

    expect(foreignHostStatus).toBe(403);
    expect(calls).toBe(0);
    expect((await fetch(api, { headers: { "cf-access-jwt-assertion": "forged" } })).status).toBe(
      200,
    );
    expect(calls).toBe(1);
    expect(token).not.toBe("forged");
    await jwtVerify(token, createLocalJWKSet(localJwks), {
      issuer: localIssuer,
      audience: localAudience,
    });
  } finally {
    await vite.close();
    await new Promise<void>((resolve, reject) =>
      gateway.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("SSE stays streamed and disconnecting the browser closes the gateway response", async () => {
  let disconnected = false;

  const gateway = httpServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("data: first\n\n");
    response.on("close", () => {
      disconnected = true;
    });
  });

  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const address = gateway.address();

  if (!address || Predicate.isString(address)) throw new Error("Missing gateway port");

  const vite = await createServer({
    configFile: false,
    appType: "custom",
    plugins: [devGatewayProxy(`http://127.0.0.1:${address.port}`)],
    server: { host: "127.0.0.1", port: 0 },
  });

  try {
    await vite.listen();
    const url = vite.resolvedUrls?.local[0];

    if (!url) throw new Error("Missing frontend dev URL");
    const abort = new AbortController();
    const response = await fetch(new URL("/api/oc/api/event", url), { signal: abort.signal });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: first\n\n");
    await reader.cancel();
    abort.abort();
    await expect.poll(() => disconnected).toBe(true);
  } finally {
    await vite.close();
    gateway.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      gateway.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("Pty upgrades carry the local identity and reject another site's Origin", async () => {
  let token = "";
  const gateway = httpServer();
  gateway.on("upgrade", (request, socket) => {
    token = String(request.headers["cf-access-jwt-assertion"] ?? "");

    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");

    socket.end(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const address = gateway.address();

  if (!address || Predicate.isString(address)) throw new Error("Missing gateway port");

  const vite = await createServer({
    configFile: false,
    appType: "custom",
    plugins: [devGatewayProxy(`http://127.0.0.1:${address.port}`)],
    server: { host: "127.0.0.1", port: 0 },
  });

  try {
    await vite.listen();
    const url = vite.resolvedUrls?.local[0];

    if (!url) throw new Error("Missing frontend dev URL");

    const upgrade = (origin: string) =>
      new Promise<number>((resolve, reject) => {
        const request = httpRequest(
          new URL("/api/oc/api/pty/pty_one/connect?ticket=fixture", url),
          {
            headers: {
              Origin: origin,
              Connection: "Upgrade",
              Upgrade: "websocket",
              "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
              "Sec-WebSocket-Version": "13",
            },
          },
        );

        request.on("upgrade", (response, socket) => {
          resolve(response.statusCode ?? 0);
          socket.destroy();
        });
        request.on("response", (response) => {
          resolve(response.statusCode ?? 0);
          response.resume();
        });
        request.on("error", reject);
        request.end();
      });

    expect(await upgrade(new URL(url).origin)).toBe(101);
    await jwtVerify(token, createLocalJWKSet(localJwks), {
      issuer: localIssuer,
      audience: localAudience,
    });
    token = "";
    expect(await upgrade("https://untrusted.example")).toBe(403);
    expect(token).toBe("");
  } finally {
    await vite.close();
    await new Promise<void>((resolve, reject) =>
      gateway.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test.each([
  "https://opencode.example",
  "http://untrusted.example",
  "http://user:password@localhost:8787",
  "http://localhost:8787/other",
])("dev gateway target rejects %s", async (url) => {
  await expect(devGatewayProxy(url)).rejects.toThrow("loopback HTTP gateway origin");
});
