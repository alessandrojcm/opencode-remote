import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Cause, Effect, Exit, Layer, ManagedRuntime, Stream } from "effect";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { KilledBySignal } from "@opencode/util/cross-spawn-spawner";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { LocalFileBackend } from "../src/files/local.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import {
  BrainSpawner,
  processLine,
  RoutedSpawner,
  SandboxSpawners,
  sweepEarlierBoots,
  type SpawnerService,
} from "../src/routing/spawner.ts";
import {
  BrainProcess,
  DEFAULT_PID_DIRECTORY as PID_DIRECTORY,
  SandboxTransports,
} from "../src/routing/transport.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "spawner-")));

mkdirSync(path.join(root, "a"), { recursive: true });

afterAll(() => rmSync(root, { recursive: true, force: true }));

const BOOT_ID = "boot-spawner-test";

const brain = Layer.mergeAll(
  BrainSpawner.layer,
  BrainProcess.layerTest({ bootId: BOOT_ID, env: {} }),
  NodeFileSystem.layer,
);

/** Everything either implementation may need, on this machine. */
const sandboxDeps = Layer.mergeAll(SandboxTransports.layerLocal, LocalFileBackend).pipe(
  Layer.provideMerge(brain),
);

const router = SandboxRouter.layer({
  routes: [{ prefix: path.join(root, "a"), sandbox: "sbx-a" }],
  dataDirectory: path.join(root, "brain-data"),
}).pipe(Layer.provide(ProjectRouteStore.layerMemory()), Layer.orDie);

type SandboxDeps = Layer.Success<typeof sandboxDeps>;

/** The runtime for one implementation, recording which Sandbox each spawner was asked for. */
function spawnerRuntime(implementation: Layer.Layer<SandboxSpawners, never, SandboxDeps>) {
  const asked: string[] = [];

  const recording = Layer.effect(
    SandboxSpawners,
    Effect.gen(function* () {
      const spawners = yield* SandboxSpawners;

      return SandboxSpawners.of((sandbox) => {
        const spawner = spawners(sandbox);

        return Spawner.make((command) => {
          asked.push(sandbox);

          return spawner.spawn(command);
        });
      });
    }),
  ).pipe(Layer.provide(implementation));

  const runtime = ManagedRuntime.make(
    RoutedSpawner.layer.pipe(
      Layer.provideMerge(recording),
      Layer.provideMerge(router),
      Layer.provideMerge(sandboxDeps),
    ),
  );

  return { runtime, asked };
}

type SpawnerRuntime = ReturnType<typeof spawnerRuntime>["runtime"];

function run(runtime: SpawnerRuntime, command: ChildProcess.Command, spawner: SpawnerService) {
  return runtime.runPromise(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);

      const [stdout, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        { concurrency: 2 },
      );

      return { stdout, code: Number(code) };
    }).pipe(Effect.scoped),
  );
}

function spawnerContract(
  name: string,
  implementation: Layer.Layer<SandboxSpawners, never, SandboxDeps>,
) {
  describe(`SandboxSpawners: ${name}`, () => {
    const { runtime, asked } = spawnerRuntime(implementation);
    const routed = () => runtime.runSync(RoutedSpawner);
    const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

    afterAll(() => runtime.dispose());

    test("RoutedSpawner sends routed processes to their Sandbox and others to the Brain", async () => {
      const before = asked.length;

      expect(
        await run(runtime, ChildProcess.make("pwd", [], { cwd: path.join(root, "a") }), routed()),
      ).toEqual({ code: 0, stdout: `${path.join(root, "a")}\n` });
      expect(await run(runtime, ChildProcess.make("pwd", [], { cwd: root }), routed())).toEqual({
        code: 0,
        stdout: `${root}\n`,
      });

      expect(asked.slice(before)).toEqual(["sbx-a"]);
    });

    test("passes stdin and stdout through", async () => {
      expect(
        await run(
          runtime,
          ChildProcess.make("cat", [], { stdin: Stream.make(new TextEncoder().encode("piped")) }),
          sandboxA(),
        ),
      ).toEqual({ code: 0, stdout: "piped" });
    });

    test("passes exit codes through, and a missing cwd exits 127", async () => {
      expect((await run(runtime, ChildProcess.make("sh", ["-c", "exit 7"]), sandboxA())).code).toBe(
        7,
      );
      expect(
        (
          await run(
            runtime,
            ChildProcess.make("true", [], { cwd: path.join(root, "missing") }),
            sandboxA(),
          )
        ).code,
      ).toBe(127);
    });

    test("refuses piped commands instead of running half of them", async () => {
      await expect(
        run(
          runtime,
          ChildProcess.make("ls").pipe(ChildProcess.pipeTo(ChildProcess.make("cat"))),
          sandboxA(),
        ),
      ).rejects.toThrow(/Piped commands/);
    });
  });
}

spawnerContract("transport (local)", SandboxSpawners.layer);

spawnerContract("test", SandboxSpawners.layerTest);

describe("SandboxSpawners: transport specifics", () => {
  const { runtime } = spawnerRuntime(SandboxSpawners.layer);
  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("quotes argv, cwd and changed environment into one shell line", () => {
    const line = processLine(
      ChildProcess.make("printf", ["%s", "it's"], {
        cwd: "/p/a b",
        env: { NEW_VAR: "x y", SAME: "1" },
      }),
      "id-1",
      { SAME: "1" },
    );

    expect(line).toContain(`echo "$$ $s" > '${PID_DIRECTORY}'/id-1`);
    expect(line).toContain(`cd -- '/p/a b' || exit 127`);
    expect(line).toContain(`exec env NEW_VAR='x y' 'printf' '%s' 'it'\\''s'`);
  });

  test("names pid files with the Brain's boot ID and removes them when the process ends", async () => {
    const { stdout } = await run(
      runtime,
      ChildProcess.make("sh", ["-c", `ls ${PID_DIRECTORY} | grep '^${BOOT_ID}-'`]),
      sandboxA(),
    );

    const own = stdout.trim().split("\n");

    expect(own.length).toBeGreaterThan(0);

    for (const id of own) expect(id).toMatch(new RegExp(`^${BOOT_ID}-[0-9a-f-]{36}$`));

    // Removal is forked into the Layer's scope; give it a moment to land.
    const remaining = () => own.filter((id) => existsSync(path.join(PID_DIRECTORY, id)));

    for (let attempt = 0; attempt < 50 && remaining().length > 0; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 20));

    expect(remaining()).toEqual([]);
    expect(readdirSync(PID_DIRECTORY).filter((id) => own.includes(id))).toEqual([]);
  });
});

/**
 * Local transports that end like OpenSSH: when the remote command dies by a signal, the ssh
 * client exits 255 instead of reporting the signal.
 */
const OpenSshTransports = Layer.effect(
  SandboxTransports,
  Effect.gen(function* () {
    const local = yield* SandboxTransports;

    return SandboxTransports.of((sandbox) => {
      const transport = local(sandbox);

      return {
        ...transport,
        run: (line, options) =>
          Effect.map(transport.run(line, options), (handle) =>
            Spawner.makeHandle({
              pid: handle.pid,
              exitCode: handle.exitCode.pipe(
                Effect.catch(() => Effect.succeed(Spawner.ExitCode(255))),
              ),
              isRunning: handle.isRunning,
              kill: handle.kill,
              stdin: handle.stdin,
              stdout: handle.stdout,
              stderr: handle.stderr,
              all: handle.all,
              getInputFd: handle.getInputFd,
              getOutputFd: handle.getOutputFd,
              unref: handle.unref,
            }),
          ),
      };
    });
  }),
).pipe(Layer.provide(SandboxTransports.layerLocal));

describe("SandboxSpawners: kills over OpenSSH", () => {
  const runtime = ManagedRuntime.make(
    SandboxSpawners.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(OpenSshTransports, LocalFileBackend)),
      Layer.provideMerge(brain),
    ),
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("reports a killed process as killed by its signal, not as ssh's 255", async () => {
    const exit = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sleep", ["10"], { cwd: path.join(root, "a") }),
        );

        yield* handle.kill();

        return yield* Effect.exit(handle.exitCode);
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(exit)).toBe(true);

    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

    expect(error).toBeInstanceOf(PlatformError.PlatformError);
    expect(error instanceof PlatformError.PlatformError && error.cause).toBeInstanceOf(
      KilledBySignal,
    );
    expect(error).toMatchObject({ cause: { signal: "SIGTERM" } });
  });

  test("passes a 255 the process chose through", async () => {
    const code = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(ChildProcess.make("sh", ["-c", "exit 255"]));

        return Number(yield* handle.exitCode);
      }).pipe(Effect.scoped),
    );

    expect(code).toBe(255);
  });
});

describe("sweepEarlierBoots", () => {
  const pids = path.join(root, "pids");

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);

      return true;
    } catch {
      return false;
    }
  };

  /** Starts a command exactly as an earlier boot's transport would, then forgets it. */
  const leftRunning = (id: string, script: string) => {
    const child = spawn(
      "sh",
      ["-c", processLine(ChildProcess.make("sh", ["-c", script]), id, {}, pids)],
      { detached: true, stdio: "ignore" },
    );

    child.unref();

    return child.pid ?? 0;
  };

  const sweep = (bootId: string) =>
    Effect.runPromise(
      sweepEarlierBoots("sbx-a").pipe(
        Effect.provide(
          SandboxTransports.layerLocal.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                BrainSpawner.layer,
                BrainProcess.layerTest({ bootId, env: {}, pidDirectory: pids }),
              ),
            ),
          ),
        ),
      ),
    );

  const waitFor = async (check: () => boolean) => {
    for (let attempt = 0; attempt < 100 && !check(); attempt++)
      await new Promise((resolve) => setTimeout(resolve, 20));
  };

  test("kills every earlier boot's process session and keeps this boot's", async () => {
    mkdirSync(pids, { recursive: true });

    const marker = path.join(root, "grandchild");
    const old = leftRunning("old-1", `sleep 30 & echo $! > ${marker}; wait`);
    const current = leftRunning("new-1", "sleep 30");

    await waitFor(
      () =>
        existsSync(marker) && readdirSync(pids).length === 2 && readFileSync(marker, "utf8") !== "",
    );

    const grandchild = Number(readFileSync(marker, "utf8").trim());

    // A finished process whose file the crash left behind.
    writeFileSync(path.join(pids, "old-2"), "999999 1\n");

    expect(await sweep("new")).toBe(1);
    await waitFor(() => !alive(old) && !alive(grandchild));

    expect(alive(old)).toBe(false);
    expect(alive(grandchild)).toBe(false);
    expect(alive(current)).toBe(true);
    expect(readdirSync(pids)).toEqual(["new-1"]);

    process.kill(-current, "SIGKILL");
  });

  test("does not kill a process that reused a recorded pid", async () => {
    mkdirSync(pids, { recursive: true });

    const unrelated = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });

    unrelated.unref();

    const pid = unrelated.pid ?? 0;

    // Recorded with a start time the live process does not have.
    writeFileSync(path.join(pids, "old-3"), `${pid} 1\n`);

    const killed = await sweep("new");

    // Without procfs there is no start time to compare, so the recorded pid is trusted.
    const procfs = existsSync("/proc/self/stat");

    expect(killed).toBe(procfs ? 0 : 1);
    expect(existsSync(path.join(pids, "old-3"))).toBe(false);

    if (procfs) {
      expect(alive(pid)).toBe(true);
      process.kill(pid, "SIGKILL");
    }
  });

  test("a Sandbox without a pid directory has nothing to sweep", async () => {
    rmSync(pids, { recursive: true, force: true });

    expect(await sweep("new")).toBe(0);
  });
});
