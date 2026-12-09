import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem, Layer, Redacted } from "effect";
import { HttpClient, HttpServer, HttpServerResponse } from "effect/http";
import { describe, expect, test } from "vite-plus/test";
import brainPackage from "../package.json" with { type: "json" };
import { BrainConfigError, brainConfig } from "../src/config.ts";
import { FS_AGENT_NAME } from "../src/files/sandbox-fs-agent.ts";
import { brainApplication } from "../src/server.ts";

/** Serves the Brain application in-process on a free port, with a stand-in OpenCode server. */
const request = (pathname: string) =>
  Effect.gen(function* () {
    const app = yield* brainApplication(
      Effect.succeed(HttpServerResponse.text("opencode", { status: 418 })),
    );

    yield* app.pipe(HttpServer.serveEffect());

    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(pathname);

    return { status: response.status, body: yield* response.text };
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest), Effect.runPromise);

describe("Brain HTTP application", () => {
  test("serves a schema-encoded health response", async () => {
    const response = await request("/healthz");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ service: "brain", status: "ok" });
  });

  test("hands every other path to the embedded OpenCode server", async () => {
    expect(await request("/projects")).toEqual({ status: 418, body: "opencode" });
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

  test("holds on the Tasks API unless BRAIN_SPRITE_HOLDS selects the keep-awake lease", async () => {
    const tasks = await readConfig({ BRAIN_PASSWORD: "secret", BRAIN_SPRITE_API: "/s.sock" });

    const lease = await readConfig({
      BRAIN_PASSWORD: "secret",
      BRAIN_SPRITE_API: "/s.sock",
      BRAIN_SPRITE_HOLDS: "keep-awake",
    });

    expect([tasks.spriteHolds, lease.spriteHolds]).toEqual(["tasks", "keep-awake"]);
    expect(
      await configError({ BRAIN_PASSWORD: "secret", BRAIN_SPRITE_HOLDS: "lease" }),
    ).toBeDefined();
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
