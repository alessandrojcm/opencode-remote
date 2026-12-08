import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Context, Effect, Layer, ManagedRuntime, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { Environment } from "@opencode/core/environment/index";
import { Watcher } from "@opencode/core/filesystem/watcher";
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { FSUtil } from "@opencode/util/fs-util";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vite-plus/test";
import { sandboxContract } from "../../sandbox/test/contract.ts";
import { SandboxFileBackend } from "../src/files/sandbox-files.ts";
import { sandbox } from "../src/sandbox-module.ts";
import { routedEnvironmentLayer, sandboxDriverFiles } from "../src/routing/environment.ts";
import { routedFSUtilLayer } from "../src/routing/routed-fs.ts";
import { routedWatcherLayer } from "../src/routing/watcher.ts";
import {
  ProjectRouteStore,
  ProjectRouteStoreError,
  RouteRefused,
  SandboxRouter,
  type Route,
} from "../src/routing/router.ts";
import { SandboxModuleLive } from "../src/routing/sandbox-backend.ts";
import { SandboxSpawners } from "../src/routing/spawner.ts";
import { agentBackend, LocalBackend, localFiles, recordingTransports } from "./files.ts";

const DATA = "/home/brain/.local/share/opencode";

let root = "";

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "routing-")));
  mkdirSync(path.join(root, "a", "src"), { recursive: true });
  mkdirSync(path.join(root, "b"), { recursive: true });
  writeFileSync(path.join(root, "a", "src", "one.ts"), "export const one = 1;\n");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A fresh store file for every test, so learned Project routes never carry over. */
let storeFile = "";

beforeEach(() => {
  storeFile = path.join(root, `store-${Math.random().toString(36).slice(2)}`, "routes.json");
});

/** The production store: a JSON file on this machine's disk. */
const fileStore = () =>
  ProjectRouteStore.layer(storeFile).pipe(Layer.provide(NodeFileSystem.layer));

function routerLayer(
  routes: readonly Route[],
  store: Layer.Layer<ProjectRouteStore, never> = ProjectRouteStore.layerMemory(),
  dataDirectory = DATA,
) {
  return SandboxRouter.layer({ routes, dataDirectory }).pipe(Layer.provide(store));
}

const useRouter = Effect.gen(function* () {
  return yield* SandboxRouter;
});

/**
 * The `SandboxRouter` contract, run over every `ProjectRouteStore` Layer. `store` makes a fresh,
 * empty store per call, so each test boots a Brain with nothing learned.
 */
function sandboxRouterContract(name: string, store: () => Layer.Layer<ProjectRouteStore>) {
  describe(`SandboxRouter: ${name}`, () => {
    const run = <A, E>(effect: Effect.Effect<A, E, SandboxRouter>) =>
      Effect.runPromise(
        effect.pipe(
          Effect.provide(
            routerLayer(
              [
                { prefix: "/projects/o/a", sandbox: "sbx-a" },
                { prefix: "/projects/o/a/nested", sandbox: "sbx-n" },
                { prefix: "/projects/o/b", sandbox: "sbx-b" },
              ],
              store(),
            ),
          ),
        ),
      );

    test("routes by longest prefix and leaves other paths on the Brain", () =>
      run(
        Effect.gen(function* () {
          const router = yield* useRouter;

          expect(yield* router.sandboxFor("/projects/o/a")).toBe("sbx-a");
          expect(yield* router.sandboxFor("/projects/o/a/src/x.ts")).toBe("sbx-a");
          expect(yield* router.sandboxFor("/projects/o/a/nested/x")).toBe("sbx-n");
          expect(yield* router.sandboxFor("/projects/o/ab")).toBeUndefined();
          expect(yield* router.sandboxFor("/projects/o/a/../b/x")).toBe("sbx-b");
          expect(yield* router.sandboxFor("relative/path")).toBeUndefined();
          expect(yield* router.sandboxFor("/home/brain/.config/opencode")).toBeUndefined();
        }),
      ));

    test("routes git by cwd, path flags and environment", () =>
      run(
        Effect.gen(function* () {
          const router = yield* useRouter;
          const sandboxOf = (command: ChildProcess.Command) => router.commandSandbox(command);

          expect(yield* sandboxOf(ChildProcess.make("ls", [], { cwd: "/projects/o/b" }))).toBe(
            "sbx-b",
          );

          expect(
            yield* sandboxOf(ChildProcess.make("git", ["-C", "/projects/o/a", "status"])),
          ).toBe("sbx-a");

          expect(
            yield* sandboxOf(
              ChildProcess.make("git", [
                "--git-dir=/brain/store",
                "--work-tree=/projects/o/b",
                "add",
                ".",
              ]),
            ),
          ).toBe("sbx-b");

          expect(
            yield* sandboxOf(
              ChildProcess.make("git", ["status"], { env: { GIT_DIR: "/projects/o/a/.git" } }),
            ),
          ).toBe("sbx-a");

          expect(
            yield* sandboxOf(ChildProcess.make("git", ["-C", "/tmp", "status"])),
          ).toBeUndefined();
        }),
      ));

    test("routes per-Project data once the Project ID is known", () =>
      run(
        Effect.gen(function* () {
          const router = yield* useRouter;

          expect(yield* router.sandboxFor(`${DATA}/snapshot/abcdef123/x`)).toBeUndefined();
          yield* router.addProject("abcdef123", "sbx-a");
          expect(yield* router.sandboxFor(`${DATA}/snapshot/abcdef123/x`)).toBe("sbx-a");
          expect(yield* router.sandboxFor(`${DATA}/worktree/abcdef/feature`)).toBe("sbx-a");
          expect(yield* router.sandboxFor(`${DATA}/snapshot/other`)).toBeUndefined();

          const moved = yield* Effect.flip(router.addProject("abcdef123", "sbx-b"));

          expect(moved).toBeInstanceOf(RouteRefused);
          expect(moved.message).toMatch(/already belongs/);
        }),
      ));

    test("refuses routes that would move the Brain's data or reassign a prefix", () =>
      run(
        Effect.gen(function* () {
          const router = yield* useRouter;

          for (const route of [
            { prefix: "/", sandbox: "sbx-x" },
            { prefix: "/home/brain", sandbox: "sbx-x" },
            { prefix: "/projects/o/a", sandbox: "sbx-b" },
            { prefix: "relative", sandbox: "sbx-x" },
          ])
            expect((yield* Effect.flip(router.add(route)))._tag).toBe("RouteRefused");

          expect(yield* router.isPrefix("/projects/o/a/")).toBe(true);
          expect(yield* router.isPrefix("/projects/o/a/src")).toBe(false);
        }),
      ));

    test("refuses a provisioned route table that would route the Brain's data", async () => {
      const built = await Effect.runPromise(
        Effect.flip(
          useRouter.pipe(Effect.provide(routerLayer([{ prefix: "/home", sandbox: "x" }], store()))),
        ),
      );

      expect(built._tag).toBe("RouteRefused");
    });
  });
}

sandboxRouterContract("JSON file store", fileStore);

sandboxRouterContract("in memory", () => ProjectRouteStore.layerMemory());

describe("SandboxRouter: learned Project routes", () => {
  test("routes learned Projects at boot from the route file", async () => {
    const file = path.join(root, "learned", "project-routes.json");
    const store = ProjectRouteStore.layer(file).pipe(Layer.provide(NodeFileSystem.layer));

    // One Brain boot learns a Project; the next boots with it already routed.
    await Effect.runPromise(
      Effect.gen(function* () {
        const router = yield* useRouter;

        yield* router.addProject("feedbeef1", "sbx-a");
      }).pipe(Effect.provide(routerLayer([], store))),
    );

    const reloaded = await Effect.runPromise(
      Effect.gen(function* () {
        const router = yield* useRouter;

        return yield* router.sandboxFor(`${DATA}/worktree/feedbe/topic`);
      }).pipe(Effect.provide(routerLayer([], store))),
    );

    expect(reloaded).toBe("sbx-a");

    const seeded = await Effect.runPromise(
      Effect.gen(function* () {
        const router = yield* useRouter;

        return yield* router.sandboxFor(`${DATA}/snapshot/c0ffee/x`);
      }).pipe(Effect.provide(routerLayer([], ProjectRouteStore.layerMemory({ c0ffee: "sbx-b" })))),
    );

    expect(seeded).toBe("sbx-b");
  });
});

/** The `ProjectRouteStore` contract, the same for every store Layer. */
function projectRouteStoreContract(name: string, store: () => Layer.Layer<ProjectRouteStore>) {
  describe(`ProjectRouteStore: ${name}`, () => {
    const run = <A, E>(effect: Effect.Effect<A, E, ProjectRouteStore>) =>
      Effect.runPromise(effect.pipe(Effect.provide(store())));

    const useStore = Effect.gen(function* () {
      return yield* ProjectRouteStore;
    });

    test("starts empty", () =>
      run(
        Effect.gen(function* () {
          const routes = yield* useStore;

          expect(yield* routes.load).toEqual({});
        }),
      ));

    test("loads what was saved last", () =>
      run(
        Effect.gen(function* () {
          const routes = yield* useStore;

          yield* routes.save({ one: "sbx-a" });
          expect(yield* routes.load).toEqual({ one: "sbx-a" });

          yield* routes.save({ one: "sbx-a", two: "sbx-b" });
          expect(yield* routes.load).toEqual({ one: "sbx-a", two: "sbx-b" });
        }),
      ));
  });
}

projectRouteStoreContract("JSON file", fileStore);

projectRouteStoreContract("in memory", () => ProjectRouteStore.layerMemory());

describe("ProjectRouteStore: JSON file", () => {
  test("fails with a tagged error on a malformed file", async () => {
    const file = path.join(root, "malformed.json");

    writeFileSync(file, "{ not json");

    const failed = await Effect.runPromise(
      Effect.flip(
        Effect.gen(function* () {
          const routes = yield* ProjectRouteStore;

          return yield* routes.load;
        }).pipe(
          Effect.provide(ProjectRouteStore.layer(file)),
          Effect.provide(NodeFileSystem.layer),
        ),
      ),
    );

    expect(failed).toBeInstanceOf(ProjectRouteStoreError);
  });
});

/** The local file backend, recording the `SandboxFiles` calls FSUtil makes. */
function recordingBackend(calls: string[]): Layer.Layer<SandboxFileBackend> {
  return Layer.effect(
    SandboxFileBackend,
    Effect.gen(function* () {
      const backend = yield* SandboxFileBackend;

      return (name: string) => {
        const files = backend(name);

        return {
          ...files,
          stat: (file) => Effect.suspend(() => (calls.push("stat"), files.stat(file))),
          lstat: (file) => Effect.suspend(() => (calls.push("lstat"), files.lstat(file))),
          scan: (pattern, options) =>
            Effect.suspend(() => (calls.push("scan"), files.scan(pattern, options))),
          readDirectoryEntries: (directory) =>
            Effect.suspend(
              () => (calls.push("readDirectoryEntries"), files.readDirectoryEntries(directory)),
            ),
        };
      };
    }),
  ).pipe(Layer.provide(LocalBackend));
}

describe("routed file seams", () => {
  test("FSUtil sends routed paths, including its bypassing methods, to the Sandbox", async () => {
    const calls: string[] = [];

    const layer = routedFSUtilLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          routerLayer(
            [{ prefix: path.join(root, "a"), sandbox: "sbx-a" }],
            undefined,
            "/brain-data",
          ),
          recordingBackend(calls),
          NodeFileSystem.layer,
        ),
      ),
    );

    const run = <A, E>(use: (util: FSUtil.Interface) => Effect.Effect<A, E>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          return yield* use(yield* FSUtil.Service);
        }).pipe(Effect.provide(layer)),
      );

    expect(await run((util) => util.scan("**/*.ts", { cwd: path.join(root, "a") }))).toEqual([
      "src/one.ts",
    ]);

    expect(await run((util) => util.readDirectoryEntries(path.join(root, "a", "src")))).toEqual([
      { name: "one.ts", type: "File" },
    ]);

    expect(
      await run((util) => util.globUp("one.ts", path.join(root, "a", "src"), path.join(root, "a"))),
    ).toEqual([path.join(root, "a", "src", "one.ts")]);

    expect(calls).toEqual(["scan", "readDirectoryEntries", "scan", "scan"]);

    // An unrouted path stays on the Brain.
    expect(await run((util) => util.isDir(path.join(root, "b")))).toBe(true);
    expect(calls).toHaveLength(4);

    writeFileSync(path.join(root, "a", "new.txt"), "x");

    const crossed = await run((util) =>
      Effect.flip(util.rename(path.join(root, "a", "new.txt"), path.join(root, "b", "new.txt"))),
    );

    expect(String(crossed)).toMatch(/across the Brain and a Sandbox/);
  });

  test("Environment files keep the local driver's semantics on SandboxFiles", async () => {
    const files = sandboxDriverFiles(localFiles);
    const nested = path.join(root, "a", "deep", "dir", "f.txt");

    await Effect.runPromise(files.write(nested, new TextEncoder().encode("abc")));

    const read = await Effect.runPromise(files.read(nested, { offset: 1, length: 1 }));

    expect(new TextDecoder().decode(read.bytes)).toBe("b");
    expect(read.info).toMatchObject({ type: "file", size: 3 });

    expect(
      (await Effect.runPromise(Effect.flip(files.read(path.join(root, "a", "deep")))))._tag,
    ).toBe("Environment.WrongKind");

    expect(
      (await Effect.runPromise(Effect.flip(files.stat(path.join(root, "a", "gone")))))._tag,
    ).toBe("Environment.NotFound");

    expect(
      (await Effect.runPromise(Effect.flip(files.stat(path.join(root, "a", "new.txt", "x")))))._tag,
    ).toBe("Environment.NotFound");

    await Effect.runPromise(files.move(nested, path.join(root, "a", "deep")));
    expect(readFileSync(path.join(root, "a", "deep", "f.txt"), "utf8")).toBe("abc");
    await Effect.runPromise(files.remove(path.join(root, "a", "deep")));
    expect(await Effect.runPromise(files.list(path.join(root, "a")))).not.toContainEqual({
      name: "deep",
      type: "directory",
    });
  });

  test("Environment routes tool files per path and refuses moves across sides", async () => {
    const calls: string[] = [];

    const layer = routedEnvironmentLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          routerLayer(
            [{ prefix: path.join(root, "a"), sandbox: "sbx-a" }],
            undefined,
            "/brain-data",
          ),
          recordingBackend(calls),
          LayerNode.compile(CrossSpawnSpawner.node),
        ),
      ),
    );

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const environment = yield* Environment.Service;
        const routed = yield* environment.files.stat(path.join(root, "a", "src", "one.ts"));
        const brain = yield* environment.files.stat(path.join(root, "b"));

        const crossed = yield* Effect.flip(
          environment.files.move(path.join(root, "a", "src", "one.ts"), path.join(root, "b", "x")),
        );

        return { routed: routed.type, brain: brain.type, crossed: crossed._tag };
      }).pipe(Effect.provide(layer)),
    );

    expect(result).toEqual({ routed: "file", brain: "directory", crossed: "Environment.Failed" });
    // Only the routed stat reached the Sandbox (the driver's `stat` is an lstat).
    expect(calls).toEqual(["lstat"]);
  });
});

describe("routed watcher", () => {
  test("watches a routed target through its Sandbox and preserves Watcher normalization", async () => {
    const targets: Array<{
      readonly target: string;
      readonly type: string;
      readonly names?: readonly string[];
      readonly ignore?: readonly string[];
    }> = [];

    let ready = 0;
    const target = path.join(root, "a", "AGENTS.md");

    const backend = Layer.succeed(
      SandboxFileBackend,
      SandboxFileBackend.of(() => ({
        ...localFiles,
        watchTarget: (input) =>
          Stream.fromEffect(
            Effect.sync(() => {
              targets.push(input);

              return { path: input.target, type: "update" as const };
            }),
          ),
      })),
    );

    const fallback = Layer.succeed(
      Watcher.Service,
      Watcher.Service.of({ subscribe: () => Effect.succeed(Stream.empty) }),
    );

    const layer = routedWatcherLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          fallback,
          backend,
          routerLayer(
            [{ prefix: path.join(root, "a"), sandbox: "sbx-a" }],
            undefined,
            "/brain-data",
          ),
        ),
      ),
    );

    const changes = await Effect.runPromise(
      Effect.gen(function* () {
        const watcher = yield* Watcher.Service;

        const stream = yield* watcher.subscribe(
          { path: target, type: "entries", names: ["z", "AGENTS.md", "z"] },
          Effect.sync(() => {
            ready += 1;
          }),
        );

        return yield* Stream.runCollect(stream);
      }).pipe(Effect.provide(layer)),
    );

    expect([...changes]).toEqual([{ path: target, type: "update" }]);
    expect(ready).toBe(1);
    expect(targets).toEqual([
      { target, type: "entries", names: ["AGENTS.md", "z"], ignore: undefined },
    ]);
  });

  test("keeps the supplied Watcher service as the fallback for Brain paths", async () => {
    const fallbackInputs: Watcher.WatchInput[] = [];
    let ready = 0;
    const target = path.join(root, "b", "brain-only.txt");

    const fallback = Layer.succeed(
      Watcher.Service,
      Watcher.Service.of({
        subscribe: (input, onReady = Effect.void) => {
          fallbackInputs.push(input);

          return Effect.succeed(
            Stream.fromEffect(onReady).pipe(
              Stream.map(() => ({ path: input.path, type: "update" as const })),
            ),
          );
        },
      }),
    );

    const layer = routedWatcherLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          fallback,
          LocalBackend,
          routerLayer(
            [{ prefix: path.join(root, "a"), sandbox: "sbx-a" }],
            undefined,
            "/brain-data",
          ),
        ),
      ),
    );

    const changes = await Effect.runPromise(
      Effect.gen(function* () {
        const watcher = yield* Watcher.Service;

        const stream = yield* watcher.subscribe(
          { path: target, type: "file" },
          Effect.sync(() => {
            ready += 1;
          }),
        );

        return yield* Stream.runCollect(stream);
      }).pipe(Effect.provide(layer)),
    );

    expect([...changes]).toEqual([{ path: target, type: "update" }]);
    expect(fallbackInputs).toEqual([{ path: target, type: "file" }]);
    expect(ready).toBe(1);
  });
});

describe("routed @remote-opencode/sandbox", () => {
  const calls: string[] = [];

  const runtime = ManagedRuntime.make(
    SandboxModuleLive.pipe(
      Layer.provideMerge(SandboxSpawners.layer),
      Layer.provideMerge(agentBackend(undefined, recordingTransports(calls))),
      Layer.provideMerge(routerLayer([], undefined, "/brain-data")),
    ),
  );

  let router: SandboxRouter["Service"];

  beforeAll(async () => {
    router = Context.get(await runtime.context(), SandboxRouter);
  });

  afterAll(() => runtime.dispose());

  /** A Sandbox handle on `directory`, after routing it to the contract's Sandbox. */
  const open = (directory: string) => {
    Effect.runSync(router.add({ prefix: directory, sandbox: "sbx-contract" }));

    return sandbox(directory);
  };

  sandboxContract("through the agent file backend and Sandbox spawner", open, {
    remote: true,
    host: "sbx-contract",
  });

  test("an unrouted path from a Sandbox handle stays local", async () => {
    const box = open(path.join(root, "a"));
    const before = calls.length;

    expect(box.remote).toBe(true);
    expect((await box.run(["sh", "-c", "pwd"], { cwd: path.join(root, "b") })).stdout).toBe(
      `${path.join(root, "b")}\n`,
    );

    expect(calls.length).toBe(before);
    expect((await box.run(["true"])).code).toBe(0);
    expect(calls.length).toBeGreaterThan(before);
  });
});
