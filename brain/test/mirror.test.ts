// Moved from plugins.test.ts (ticket 50); slice A owns this file.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { PluginMirror } from "../src/plugins/mirror.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import { BrainSpawner } from "../src/routing/spawner.ts";
import { BrainProcess, SandboxTransports } from "../src/routing/transport.ts";
import { createFakeSsh } from "./fake-ssh.ts";

// Only the ssh-backed mirror reaches its Sandbox through the fake ssh.
const fake = createFakeSsh();

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mirror-")));
const sandboxSide = path.join(root, "sandbox", "repo");
const config = path.join(sandboxSide, ".opencode");

afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const router = SandboxRouter.layer({
  routes: [{ prefix: sandboxSide, sandbox: "sbx-m" }],
  dataDirectory: path.join(root, "brain"),
}).pipe(Layer.provide(ProjectRouteStore.layerMemory()), Layer.orDie);

const transports = SandboxTransports.layer(() => ({ command: fake.command })).pipe(
  Layer.provide(
    Layer.mergeAll(
      BrainSpawner.layer,
      BrainProcess.layerTest({ bootId: "boot-test", env: {} }),
      NodeFileSystem.layer,
    ),
  ),
);

function refresh(runtime: ManagedRuntime.ManagedRuntime<PluginMirror, never>, directory: string) {
  return runtime.runPromiseExit(
    Effect.gen(function* () {
      const mirror = yield* PluginMirror;

      return yield* mirror.refresh(directory);
    }),
  );
}

function mirrorContract(name: string, layer: Layer.Layer<PluginMirror>) {
  describe(`PluginMirror: ${name}`, () => {
    const runtime = ManagedRuntime.make(layer);

    beforeAll(() => write(path.join(config, "plugins", "p.ts"), "export default 1;\n"));
    afterAll(() => runtime.dispose());

    test("leaves a routed plugin directory on the Brain as the Sandbox has it", async () => {
      expect(Exit.isSuccess(await refresh(runtime, config))).toBe(true);
      expect(readFileSync(path.join(config, "plugins", "p.ts"), "utf8")).toBe(
        "export default 1;\n",
      );
    });

    test("refuses a whole Working copy", async () => {
      expect(String(await refresh(runtime, sandboxSide))).toMatch(
        /not a mirrored plugin directory/,
      );
    });

    test("refuses a path on the Brain", async () => {
      expect(String(await refresh(runtime, path.join(root, "elsewhere")))).toMatch(
        /not a mirrored plugin directory/,
      );
    });
  });
}

mirrorContract("ssh", PluginMirror.layer.pipe(Layer.provide(Layer.mergeAll(router, transports))));

mirrorContract("noop", PluginMirror.layerNoop.pipe(Layer.provide(router)));

describe("PluginMirror: ssh specifics", () => {
  const runtime = ManagedRuntime.make(
    PluginMirror.layer.pipe(Layer.provide(Layer.mergeAll(router, transports))),
  );

  afterAll(() => runtime.dispose());

  const rsyncCalls = () =>
    fake.calls().filter((call) => call.host === "sbx-m" && call.line.includes("rsync")).length;

  test("pulls through the routed Sandbox's transport, once for concurrent refreshes", async () => {
    write(path.join(config, "plugins", "p.ts"), "export default 1;\n");

    const before = rsyncCalls();

    await runtime.runPromise(
      Effect.gen(function* () {
        const mirror = yield* PluginMirror;

        yield* Effect.all([mirror.refresh(config), mirror.refresh(config)], {
          concurrency: "unbounded",
        });
      }),
    );

    expect(rsyncCalls() - before).toBe(1);

    // Once settled, the next refresh pulls again.
    expect(Exit.isSuccess(await refresh(runtime, config))).toBe(true);
    expect(rsyncCalls() - before).toBe(2);
  });

  test("removes the Brain's copy when the Sandbox loses the directory", async () => {
    rmSync(config, { recursive: true, force: true });

    expect(Exit.isSuccess(await refresh(runtime, config))).toBe(true);
    expect(existsSync(config)).toBe(false);
  });
});
