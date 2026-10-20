import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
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
  PID_DIRECTORY,
  processLine,
  RoutedSpawner,
  SandboxSpawners,
  type SpawnerService,
} from "../src/routing/spawner.ts";
import { BrainProcess, SandboxTransports } from "../src/routing/transport.ts";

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

    expect(line).toContain(`echo $$ > ${PID_DIRECTORY}/id-1`);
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
