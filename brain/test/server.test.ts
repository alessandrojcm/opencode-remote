import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem, Layer, Option, Redacted } from "effect";
import { HttpClient, HttpClientRequest, HttpServer, HttpServerResponse } from "effect/http";
import { describe, expect, test } from "vite-plus/test";
import brainPackage from "../package.json" with { type: "json" };
import { BrainConfigError, brainConfig } from "../src/config.ts";
import { FS_AGENT_NAME } from "../src/files/sandbox-fs-agent.ts";
import { brainApplication } from "../src/server.ts";

/** Serves the Brain application in-process on a free port, with a stand-in OpenCode server. */
const request = (
  pathname: string,
  init: { method?: "GET" | "OPTIONS"; headers?: Record<string, string> } = {},
) =>
  Effect.gen(function* () {
    const app = yield* brainApplication(
      Effect.succeed(HttpServerResponse.text("opencode", { status: 418 })),
    );

    yield* app.pipe(HttpServer.serveEffect());

    const client = yield* HttpClient.HttpClient;

    const response = yield* client.execute(
      HttpClientRequest.make(init.method ?? "GET")(pathname, { headers: init.headers ?? {} }),
    );

    return {
      status: response.status,
      body: yield* response.text,
      allowOrigin: response.headers["access-control-allow-origin"],
    };
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest), Effect.runPromise);

/** What Chromium sends from the desktop app's renderer to a remote server. */
const desktop = {
  Origin: "oc://renderer",
  "Sec-Fetch-Site": "cross-site",
  "Sec-Fetch-Mode": "cors",
};

describe("Brain HTTP application", () => {
  test("serves a schema-encoded health response", async () => {
    const response = await request("/healthz");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ service: "brain", status: "ok" });
  });

  test("hands every other path to the embedded OpenCode server", async () => {
    expect(await request("/projects")).toMatchObject({ status: 418, body: "opencode" });
  });

  test("admits the desktop app's renderer across origins, as `opencode serve` does", async () => {
    const preflight = await request("/auth/connect/code", {
      method: "OPTIONS",
      headers: {
        ...desktop,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });

    expect(preflight.status).toBeLessThan(300);
    expect(preflight.allowOrigin).toBe("oc://renderer");

    const get = await request("/auth/connect/code", { headers: desktop });

    expect(get).toMatchObject({ status: 418, body: "opencode", allowOrigin: "oc://renderer" });
  });

  test("refuses other sites' browser requests before OpenCode sees them", async () => {
    const foreign = await request("/api/session", {
      headers: { ...desktop, Origin: "https://evil.example.test" },
    });

    expect(foreign.status).toBe(403);
    expect(foreign.allowOrigin).toBeUndefined();
  });
});

const files = new Map([
  ["/run/password", "file-secret\n"],
  [
    "/run/routes.json",
    JSON.stringify({
      pluginMirror: "none",
      sandboxes: { "sbx-a": {} },
      routes: [{ prefix: "/projects/a", sandbox: "sbx-a" }],
    }),
  ],
  ["/run/bad-routes.json", JSON.stringify({ routes: [{ prefix: "relative", sandbox: "sbx-a" }] })],
]);

const withEnv = (env: Record<string, string>) =>
  Layer.mergeAll(
    ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
    FileSystem.layerNoop({
      readFileString: (path) => {
        const text = files.get(path);

        return text === undefined
          ? Effect.die(new Error(`unexpected read ${path}`))
          : Effect.succeed(text);
      },
    }),
  );

const readConfig = (env: Record<string, string>) =>
  brainConfig.pipe(Effect.provide(withEnv(env)), Effect.runPromise);

const configError = (env: Record<string, string>) =>
  brainConfig.pipe(Effect.flip, Effect.provide(withEnv(env)), Effect.runPromise);

describe("brainConfig", () => {
  test("defaults the listen address and has no routes without a routes file", async () => {
    const config = await readConfig({ BRAIN_PASSWORD: "secret" });

    expect(Redacted.value(config.password)).toBe("secret");
    expect(config).toMatchObject({ hostname: "127.0.0.1", port: 4096, routes: { routes: [] } });
  });

  test("reads the password file, port 0 and the routes file with its plugin mirror mode", async () => {
    const config = await readConfig({
      BRAIN_PASSWORD_FILE: "/run/password",
      BRAIN_HOSTNAME: "0.0.0.0",
      PORT: "0",
      BRAIN_ROUTES: "/run/routes.json",
    });

    expect(Redacted.value(config.password)).toBe("file-secret");
    expect(config).toMatchObject({
      hostname: "0.0.0.0",
      port: 0,
      routes: {
        pluginMirror: "none",
        sandboxes: { "sbx-a": {} },
        routes: [{ prefix: "/projects/a", sandbox: "sbx-a" }],
      },
    });
  });

  test("installs the pinned registry fs agent unless BRAIN_FS_AGENT_PACKAGE names another", async () => {
    const version = brainPackage.dependencies[FS_AGENT_NAME].replace("workspace:", "");
    const pinned = await readConfig({ BRAIN_PASSWORD: "secret" });

    expect(pinned.fsAgent).toEqual({ spec: `${FS_AGENT_NAME}@${version}`, version });

    const tarball = await readConfig({
      BRAIN_PASSWORD: "secret",
      BRAIN_FS_AGENT_PACKAGE: "/tmp/fs-agent.tgz",
    });

    expect(tarball.fsAgent).toEqual({ spec: "/tmp/fs-agent.tgz", version });
  });

  test.each([
    ["https://api.sprites.dev/v1/gateway/github/c", true],
    ["http://sprite.internal/v1/gateway/github/c", true],
    ["http://example.com/v1/gateway/github/c", false],
  ])("BRAIN_GITHUB_GATEWAY %s accepted: %s", async (gateway, accepted) => {
    const env = { BRAIN_PASSWORD: "secret", BRAIN_GITHUB_GATEWAY: gateway };

    if (accepted)
      expect((await readConfig(env)).lifecycle.githubGateway).toEqual(Option.some(gateway));
    else await expect(readConfig(env)).rejects.toThrow();
  });

  test("fails with a tagged error without a password", async () => {
    expect(await configError({})).toBeInstanceOf(BrainConfigError);
  });

  test("fails with a tagged error on an invalid routes file", async () => {
    const error = await configError({
      BRAIN_PASSWORD: "secret",
      BRAIN_ROUTES: "/run/bad-routes.json",
    });

    expect(error).toBeInstanceOf(BrainConfigError);
    expect(error.message).toBe("Invalid routes file /run/bad-routes.json");
  });
});
