import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { SdkPlugins } from "@opencode/core/plugin/sdk";
import type { Plugin } from "@opencode/plugin/effect/plugin";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { BrainPluginGuard, guardOperations } from "../src/brain-plugins/guard.ts";
import { BRAIN_HOST_VERSION, BrainHost } from "../src/brain-plugins/host.ts";
import { BrainPlugins } from "../src/brain-plugins/loader.ts";
import { SpriteTasks } from "../src/holds/sprite-tasks.ts";
import { TaskHolds } from "../src/holds/task-holds.ts";

const directory = mkdtempSync(path.join(tmpdir(), "brain-plugins-"));

afterAll(() => rmSync(directory, { recursive: true, force: true }));

/**
 * A plugin file with no imports: its setup calls the fake context's `setup`, which records the
 * label and the Brain directory it found through `BrainHost`.
 */
function pluginFile(name: string, id: string, label: string, version = BRAIN_HOST_VERSION) {
  writeFileSync(
    path.join(directory, name),
    `export const serverVersion = ${JSON.stringify(version)};
export default { id: ${JSON.stringify(id)}, effect: (context) => context.setup(${JSON.stringify(label)}) };
`,
  );
}

const registered: string[] = [];
const setups: string[] = [];

/** Records each registration and runs its setup against a fake plugin context. */
const FakeSdkPlugins = Layer.succeed(
  SdkPlugins.Service,
  SdkPlugins.Service.of({
    register: (plugin: Plugin) => {
      registered.push(plugin.id);

      const context = {
        setup: (label: string) =>
          Effect.gen(function* () {
            setups.push(`${label}@${(yield* BrainHost).brainDirectory}`);
          }),
      };

      // SAFETY: the fixtures only call `setup` on their context.
      return plugin.effect(context as never).pipe(Effect.scoped);
    },
    all: () => [],
  }),
);

const host = Layer.effect(
  BrainHost,
  Effect.gen(function* () {
    return BrainHost.of({
      version: BRAIN_HOST_VERSION,
      brainDirectory: "/srv/brain",
      activeSessions: Effect.succeed(new Set()),
      authorizeProject: () => Effect.succeed(false),
      configRepos: {
        attach: () => Effect.void,
        status: (kind) => Effect.succeed({ kind, attached: false, dirty: false, conflict: false }),
        sync: (kind) => Effect.succeed({ kind, attached: false, dirty: false, conflict: false }),
        startupSync: (kind) =>
          Effect.succeed({ kind, attached: false, dirty: false, conflict: false }),
        syncAll: Effect.succeed([]),
        discoverBlueprints: Effect.succeed([]),
        origin: () => Effect.succeed(undefined),
      },
      configRecovery: {
        status: Effect.succeed({
          candidate: {
            bootId: "test",
            revisions: { skills: null, opencode: null },
            valid: false,
            verified: false,
          },
          checkpoint: null,
        }),
        confirm: () => Effect.void,
        invalidate: Effect.void,
        pluginSetup: Effect.void,
      },
      secrets: {
        names: Effect.succeed([]),
        set: () => Effect.void,
        remove: () => Effect.void,
        tokenStatus: Effect.succeed({ configured: false }),
        replaceToken: () => Effect.void,
        applyToken: Effect.void,
      },
      projectSecrets: {
        names: () => Effect.succeed([]),
        set: () => Effect.void,
        remove: () => Effect.void,
      },
      configSyncErrors: Effect.succeed({}),
      setConfigSyncError: () => Effect.void,
      customizationStatus: Effect.succeed({ plugins: [] }),
      holds: yield* TaskHolds,
      lifecycle: {
        blueprints: Effect.succeed([]),
        repositories: Effect.succeed([]),
        create: () => Effect.die("unused"),
        editSetup: () => Effect.die("unused"),
        projects: Effect.succeed([]),
        status: () => Effect.die("unused"),
        cancel: () => Effect.die("unused"),
        fnoxStatus: () => Effect.die("unused"),
        awaitBuild: () => Effect.void,
      },
    });
  }),
).pipe(Layer.provide(TaskHolds.layer()), Layer.provide(SpriteTasks.layerMemory));

pluginFile("a-probe.mjs", "brain.probe", "probe-1");

pluginFile("task.mjs", "brain.task", "task-1");

pluginFile("z-reset-tool.mjs", "brain.reset-tool", "reset-1");

writeFileSync(path.join(directory, "README.md"), "not a plugin");

const runtime = ManagedRuntime.make(
  BrainPlugins.layer(directory).pipe(
    Layer.provideMerge(BrainPluginGuard.layer),
    Layer.provide(Layer.mergeAll(FakeSdkPlugins, host, NodeFileSystem.layer)),
  ),
);

afterAll(() => runtime.dispose());

const reload = () => runtime.runPromise(Effect.flatMap(BrainPlugins, (plugins) => plugins.reload));

const fresh = () => {
  registered.length = 0;
  setups.length = 0;
};

describe("BrainPlugins", () => {
  test("registers brain.task first, then the rest, each with the host", async () => {
    await runtime.runPromise(BrainPlugins);

    expect(registered).toEqual(["brain.task", "brain.probe", "brain.reset-tool"]);
    expect(setups).toEqual(["task-1@/srv/brain", "probe-1@/srv/brain", "reset-1@/srv/brain"]);
  });

  test("guards only registered members of the guarded set", async () => {
    const guarded = await runtime.runPromise(
      Effect.flatMap(BrainPluginGuard, (guard) => guard.guarded),
    );

    expect([...guarded]).toEqual(["brain.task"]);
  });

  test("an unchanged file is not registered again", async () => {
    fresh();

    const outcomes = await reload();

    expect(registered).toEqual([]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
    ]);
  });

  test("a changed file is imported again and replaces only its own plugin", async () => {
    fresh();
    pluginFile("a-probe.mjs", "brain.probe", "probe-2");

    await reload();

    expect(registered).toEqual(["brain.probe"]);
    expect(setups).toEqual(["probe-2@/srv/brain"]);
  });

  test("a file that fails to import, targets another server or is no Brain plugin is refused", async () => {
    fresh();
    writeFileSync(path.join(directory, "a-probe.mjs"), "export const = broken;");
    pluginFile("task.mjs", "brain.task", "task-old", "0+opencode-2.0.0");
    pluginFile("other.mjs", "user.thing", "other");
    pluginFile("copy.mjs", "brain.reset-tool", "copy");

    const outcomes = await reload();

    expect(registered).toEqual([]);

    const refused = Object.fromEntries(
      outcomes.flatMap((outcome) =>
        outcome.status === "refused" ? [[path.basename(outcome.file), outcome.error]] : [],
      ),
    );

    expect(Object.keys(refused).sort()).toEqual([
      "a-probe.mjs",
      "copy.mjs",
      "other.mjs",
      "task.mjs",
    ]);
    expect(refused["a-probe.mjs"]).toMatch(/^import failed/);
    expect(refused["task.mjs"]).toMatch(/built for server 0\+opencode-2\.0\.0/);
    expect(refused["other.mjs"]).toMatch(/no default Brain plugin/);
    expect(refused["copy.mjs"]).toMatch(/already loaded from another file/);

    // The registered versions are the ones that loaded last.
    const loaded = await runtime.runPromise(
      Effect.flatMap(BrainPlugins, (plugins) => plugins.loaded),
    );

    expect(loaded.map((plugin) => [plugin.id, path.basename(plugin.file)])).toEqual([
      ["brain.task", "task.mjs"],
      ["brain.probe", "a-probe.mjs"],
      ["brain.reset-tool", "z-reset-tool.mjs"],
    ]);

    unlinkSync(path.join(directory, "other.mjs"));
    unlinkSync(path.join(directory, "copy.mjs"));
  });

  test("the next good release recovers", async () => {
    fresh();
    pluginFile("a-probe.mjs", "brain.probe", "probe-3");
    pluginFile("task.mjs", "brain.task", "task-1");

    await reload();

    // task.mjs is byte-identical to the registered version again, so only the probe changes.
    expect(registered).toEqual(["brain.probe"]);
    expect(setups).toEqual(["probe-3@/srv/brain"]);
  });
});

describe("guardOperations", () => {
  const remove = (target: string) => ({ type: "remove" as const, target });
  const add = (target: string) => ({ type: "add" as const, target, options: {} });
  const guarded = new Set(["brain.task", "brain.secrets"]);

  test.each(["*", "brain.*", "brain.task"])("re-adds a guarded ID after -%s", (selector) => {
    const operations = [add("./user-plugin"), remove(selector), remove("user.other")];

    const guardedOps = guardOperations(operations, guarded);

    expect(guardedOps.slice(0, 3)).toEqual(operations);
    expect(guardedOps.slice(3).map((operation) => operation.target)).toEqual(
      selector === "brain.task" ? ["brain.task"] : ["brain.task", "brain.secrets"],
    );
    expect(guardedOps.slice(3).every((operation) => operation.type === "add")).toBe(true);
  });

  test("leaves operations that remove no guarded ID alone", () => {
    const operations = [remove("brain.reset-tool"), remove("opencode.*"), add("brain.task")];

    expect(guardOperations(operations, guarded)).toBe(operations);
  });

  test("never adds an ID that is not registered", () => {
    expect(guardOperations([remove("*")], new Set())).toEqual([remove("*")]);
  });
});
