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
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Scope,
  Stream,
} from "effect";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { KilledBySignal } from "@opencode/util/cross-spawn-spawner";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { LocalFileBackend } from "../src/files/local.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import {
  BrainSpawner,
  KILL_NO_RECORD,
  KILL_NOT_RUNNING,
  KILL_SIGNALLED,
  killLine,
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

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

const waitFor = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 100 && !check(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 20));
};

/** Waits, as an Effect, until `pid` has exited and been reaped. */
const exited = (pid: number) => Effect.promise(() => waitFor(() => !alive(pid)));

/** The same handle with some members replaced. */
function rehandle(
  handle: Spawner.ChildProcessHandle,
  overrides: Partial<Parameters<typeof Spawner.makeHandle>[0]>,
) {
  return Spawner.makeHandle({
    pid: handle.pid,
    exitCode: handle.exitCode,
    isRunning: handle.isRunning,
    kill: handle.kill,
    stdin: handle.stdin,
    stdout: handle.stdout,
    stderr: handle.stderr,
    all: handle.all,
    getInputFd: handle.getInputFd,
    getOutputFd: handle.getOutputFd,
    unref: handle.unref,
    ...overrides,
  });
}

interface SshClientOptions {
  /** What reaches the Sandbox instead of each line (`exit 255` for an unreachable host). */
  readonly rewrite?: (line: string) => string;
  /** Collects each client's disconnect, newest last: it ends the client, not its command. */
  readonly disconnects?: Effect.Effect<void>[];
}

/**
 * Local transports whose clients behave like ssh's: the command runs in the Layer's scope, apart
 * from its client, so ending the client (its kill, its scope or a disconnect) leaves the command
 * running and ends the client with 255, as does a command killed by a signal. Only a signal sent
 * to the command itself stops it.
 */
const sshClients = ({ rewrite = (line) => line, disconnects }: SshClientOptions = {}) =>
  Layer.effect(
    SandboxTransports,
    Effect.gen(function* () {
      const local = yield* SandboxTransports;
      const commands = yield* Effect.scope;

      return SandboxTransports.of((sandbox) => {
        const transport = local(sandbox);

        return {
          ...transport,
          run: (line, options) =>
            Effect.gen(function* () {
              const remote = yield* transport
                .run(rewrite(line), options)
                .pipe(Scope.provide(commands));

              const ended = yield* Deferred.make<void>();
              const end = Deferred.succeed(ended, undefined).pipe(Effect.asVoid);

              disconnects?.push(end);
              yield* Effect.addFinalizer(() => end);

              return rehandle(remote, {
                exitCode: Effect.raceFirst(
                  remote.exitCode.pipe(Effect.catch(() => Effect.succeed(Spawner.ExitCode(255)))),
                  Deferred.await(ended).pipe(Effect.as(Spawner.ExitCode(255))),
                ),
                isRunning: Effect.zipWith(
                  remote.isRunning,
                  Deferred.isDone(ended),
                  (running, done) => running && !done,
                ),
                kill: () => end,
                stdout: remote.stdout.pipe(Stream.interruptWhen(Deferred.await(ended))),
              });
            }),
        };
      });
    }),
  ).pipe(Layer.provide(SandboxTransports.layerLocal));

const SshClientTransports = sshClients();

const BOOT_ID = "boot-spawner-test";

/** The Brain's own services, recording Sandbox pids in `pidDirectory`. */
const brainWith = (pidDirectory: string = PID_DIRECTORY) =>
  Layer.mergeAll(
    BrainSpawner.layer,
    BrainProcess.layerTest({ bootId: BOOT_ID, env: {}, pidDirectory }),
    NodeFileSystem.layer,
  );

const brain = brainWith();

/** The pid files in `directory`, if any. */
const pidFiles = (directory: string) => (existsSync(directory) ? readdirSync(directory) : []);

/** Runs another boot's crash sweep of `directory` on sbx-a: the process sessions it killed. */
const sweepAs = (bootId: string, pidDirectory: string) =>
  Effect.runPromise(
    sweepEarlierBoots("sbx-a").pipe(
      Effect.provide(
        SandboxTransports.layerLocal.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              BrainSpawner.layer,
              BrainProcess.layerTest({ bootId, env: {}, pidDirectory }),
            ),
          ),
        ),
      ),
    ),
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

    test("closing the scope stops the process and its children without a kill", async () => {
      const pids = await runtime.runPromise(
        Effect.gen(function* () {
          const handle = yield* sandboxA().spawn(
            ChildProcess.make("sh", ["-c", "sleep 30 & echo $! $$; wait"], {
              cwd: path.join(root, "a"),
            }),
          );

          const first = yield* handle.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runHead,
          );

          return Option.getOrElse(first, () => "")
            .split(" ")
            .map(Number);
        }).pipe(Effect.scoped),
      );

      expect(pids).toHaveLength(2);

      await waitFor(() => !pids.some(alive));

      expect(pids.filter(alive)).toEqual([]);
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

spawnerContract(
  "transport (ssh-like client)",
  SandboxSpawners.layer.pipe(
    Layer.provide(Layer.mergeAll(SshClientTransports, LocalFileBackend)),
    Layer.provide(brain),
  ),
);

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
          ChildProcess.make("sh", ["-c", "echo started; exec sleep 10"], {
            cwd: path.join(root, "a"),
          }),
        );

        // Only a signal the remote stop delivered makes the 255 a kill; that needs the pid file.
        yield* started(handle);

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

  test("a kill that signalled nothing leaves a 255 the process chose as 255", async () => {
    const codes = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(ChildProcess.make("sh", ["-c", "exit 255"]));
        const first = Number(yield* handle.exitCode);

        // The process is gone, so the remote stop finds nothing to signal; the second finds no
        // record, which this handle removed itself.
        yield* handle.kill();
        yield* handle.kill();

        return [first, Number(yield* handle.exitCode)];
      }).pipe(Effect.scoped),
    );

    expect(codes).toEqual([255, 255]);
  });
});

/** The native spawner's tag for a failed kill (no errno). */
const killFailureReason: PlatformError.SystemErrorTag = "Unknown";

const killFailure = (handle: Spawner.ChildProcessHandle) =>
  PlatformError.systemError({
    _tag: killFailureReason,
    module: "ChildProcess",
    method: "kill",
    pathOrDescriptor: String(handle.pid),
    cause: new Error("Failed to kill child process"),
  });

/** A spawner runtime on `transports` (over this machine's disk and the Brain's own spawner). */
const transportRuntime = (
  transports: Layer.Layer<SandboxTransports, never, Layer.Success<typeof brain>>,
  pidDirectory: string = PID_DIRECTORY,
) =>
  ManagedRuntime.make(
    SandboxSpawners.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(transports, LocalFileBackend)),
      Layer.provideMerge(brainWith(pidDirectory)),
    ),
  );

/** `base` running `rewrite(line)` instead of each line, with its handle changed. */
const changedHandles = (
  change: (handle: Spawner.ChildProcessHandle) => Spawner.ChildProcessHandle,
  rewrite: (line: string) => string = (line) => line,
  base: Layer.Layer<SandboxTransports, never, Layer.Success<typeof brain>> = OpenSshTransports,
) =>
  Layer.effect(
    SandboxTransports,
    Effect.gen(function* () {
      const ssh = yield* SandboxTransports;

      return SandboxTransports.of((sandbox) => {
        const transport = ssh(sandbox);

        return {
          ...transport,
          run: (line, options) => Effect.map(transport.run(rewrite(line), options), change),
        };
      });
    }),
  ).pipe(Layer.provide(base));

/** The pid directory for one suite, removed afterwards. */
const ownPidDirectory = (name: string) => {
  const directory = path.join(root, name);

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  return directory;
};

const started = (handle: Spawner.ChildProcessHandle) =>
  handle.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead);

const unreachable = (line: string) => (line.includes("pkill") ? "exit 255" : line);

describe("SandboxSpawners: a kill before the process recorded its pid", () => {
  const pids = ownPidDirectory("unrecorded-pids");

  // Each process line waits before writing its pid file, so a prompt kill finds no record.
  const runtime = transportRuntime(
    changedHandles(
      (handle) => handle,
      (line) => (line.includes('echo "$$ $s"') ? `sleep 2; ${line}` : line),
    ),
    pids,
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("reads as killed by its signal once the scope's release ended it", async () => {
    const exit = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA()
          .spawn(ChildProcess.make("sleep", ["10"]))
          .pipe(Effect.scoped);

        return yield* Effect.exit(handle.exitCode);
      }),
    );

    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      cause: { signal: "SIGTERM" },
    });
    expect(pidFiles(pids)).toEqual([]);
  });

  test("reads as killed by its signal once the local kill ended it", async () => {
    const exit = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(ChildProcess.make("sleep", ["10"]));

        yield* handle.kill();

        return yield* Effect.exit(handle.exitCode);
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      cause: { signal: "SIGTERM" },
    });
    expect(pidFiles(pids)).toEqual([]);
  });
});

describe("SandboxSpawners: a client that exits before the remote stop reports", () => {
  // Kill lines report their status a second after signalling, as a slow ssh round trip can.
  const runtime = transportRuntime(
    changedHandles(
      (handle) => handle,
      (line) => (line.includes("pkill") ? `(${line}); s=$?; sleep 1; exit $s` : line),
    ),
    ownPidDirectory("slow-stop-pids"),
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("reads its 255 as killed by the signal the stop delivered", async () => {
    const [exit] = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "echo started; exec sleep 10"]),
        );

        yield* started(handle);

        return yield* Effect.all([Effect.exit(handle.exitCode), handle.kill()], {
          concurrency: 2,
        });
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      cause: { signal: "SIGTERM" },
    });
  });
});

describe("SandboxSpawners: kills whose local client has already exited", () => {
  /*
   * The race behind a flaky kill: the remote signal ends the client, Node has seen it exit, but
   * its stdio has not closed, so it still reads as running and the native kill fails with
   * "Failed to kill child process". Here every client is in that state when killed.
   */
  const runtime = transportRuntime(
    changedHandles((handle) => {
      let settled = false;

      return rehandle(handle, {
        exitCode: handle.exitCode.pipe(Effect.ensuring(Effect.sync(() => (settled = true)))),
        isRunning: Effect.sync(() => !settled),
        kill: () =>
          handle.exitCode.pipe(Effect.ignore, Effect.andThen(Effect.fail(killFailure(handle)))),
      });
    }),
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("a kill that reached the process succeeds and reads as killed by its signal", async () => {
    const exit = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "echo started; exec sleep 10"], {
            cwd: path.join(root, "a"),
          }),
        );

        // Its pid file is written before it starts, so the remote kill can find it.
        yield* handle.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead);

        yield* handle.kill();

        return yield* Effect.exit(handle.exitCode);
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      cause: { signal: "SIGTERM" },
    });
  });
});

describe("SandboxSpawners: kills that cannot reach the Sandbox", () => {
  const pids = ownPidDirectory("kill-unreachable-pids");

  // Kill lines fail like an unreachable host, and the local client cannot be killed either.
  const runtime = transportRuntime(
    changedHandles(
      (handle) => rehandle(handle, { kill: () => Effect.fail(killFailure(handle)) }),
      unreachable,
    ),
    pids,
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("reports the client's kill failure while the process still runs", async () => {
    const exit = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "echo started; exec sleep 10"], {
            cwd: path.join(root, "a"),
          }),
        );

        yield* started(handle);

        return yield* Effect.exit(handle.kill());
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      cause: { message: "Failed to kill child process" },
    });

    // Scope release could not reach the Sandbox either, so the record stays for the sweep.
    expect(pidFiles(pids)).toHaveLength(1);
    // Here the local client was the process, so the transport's release already stopped it.
    expect(await sweepAs("next-boot", pids)).toBe(0);
    expect(pidFiles(pids)).toEqual([]);
  });
});

describe("SandboxSpawners: a remote stop that cannot reach the Sandbox", () => {
  const pids = ownPidDirectory("unreachable-pids");

  // ssh-like clients whose kill fails, on a Sandbox kill lines never reach.
  const runtime = transportRuntime(
    changedHandles(
      (handle) => rehandle(handle, { kill: () => Effect.fail(killFailure(handle)) }),
      undefined,
      sshClients({ rewrite: unreachable }),
    ),
    pids,
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("a failed kill and the scope's release keep the pid file for the next boot's sweep", async () => {
    const { kill, during } = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "echo started; exec sleep 30"]),
        );

        yield* started(handle);

        const kill = yield* Effect.exit(handle.kill());

        return { kill, during: pidFiles(pids) };
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(kill)).toBe(true);
    expect(during).toHaveLength(1);
    expect(pidFiles(pids)).toEqual(during);

    // The command is still running on the Sandbox; the next boot finds and stops it.
    expect(await sweepAs("next-boot", pids)).toBe(1);
    expect(pidFiles(pids)).toEqual([]);
  });
});

describe("SandboxSpawners: a local client that ends before its command", () => {
  const pids = ownPidDirectory("disconnect-pids");
  const disconnects: Effect.Effect<void>[] = [];
  const runtime = transportRuntime(sshClients({ disconnects }), pids);

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  /** Starts a shell with a child, disconnects its client and returns both pids. */
  const disconnected = (awaitExit: boolean) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "sleep 30 & echo $! $$; wait"]),
        );

        const first = yield* started(handle);

        yield* disconnects.at(-1) ?? Effect.void;

        expect(yield* handle.isRunning).toBe(false);

        if (awaitExit) expect(Number(yield* handle.exitCode)).toBe(255);

        return Option.getOrElse(first, () => "")
          .split(" ")
          .map(Number);
      }).pipe(Effect.scoped),
    );

  test.each([
    ["without", false],
    ["after", true],
  ])("closing the scope %s its 255 still stops the remote command", async (_, awaitExit) => {
    const processes = await disconnected(awaitExit);

    expect(processes).toHaveLength(2);

    await waitFor(() => !processes.some(alive));

    expect(processes.filter(alive)).toEqual([]);

    await waitFor(() => pidFiles(pids).length === 0);

    expect(pidFiles(pids)).toEqual([]);
  });

  test("closing the scope stops children that outlive the session's leader", async () => {
    const [child = 0, leader = 0] = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "sleep 30 & echo $! $$; exit 0"]),
        );

        const first = yield* started(handle);

        const processes = Option.getOrElse(first, () => "")
          .split(" ")
          .map(Number);

        // The leader is gone (and reaped) before the scope closes; its child still runs.
        yield* exited(processes[1] ?? 0);

        return processes;
      }).pipe(Effect.scoped),
    );

    try {
      expect(alive(leader)).toBe(false);

      await waitFor(() => !alive(child));

      expect(alive(child)).toBe(false);

      await waitFor(() => pidFiles(pids).length === 0);

      expect(pidFiles(pids)).toEqual([]);
    } finally {
      if (child && alive(child)) process.kill(child, "SIGKILL");
    }
  });

  test("a 255 the process chose passes through, and its pid file goes", async () => {
    const code = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(ChildProcess.make("sh", ["-c", "exit 255"]));

        return Number(yield* handle.exitCode);
      }).pipe(Effect.scoped),
    );

    expect(code).toBe(255);

    await waitFor(() => pidFiles(pids).length === 0);

    expect(pidFiles(pids)).toEqual([]);
  });
});

describe("SandboxSpawners: a local kill that fails after the remote signal", () => {
  const pids = ownPidDirectory("ignored-pids");

  // Kill lines report a delivered signal the process ignores; the local client cannot be killed.
  const runtime = transportRuntime(
    changedHandles(
      (handle) => rehandle(handle, { kill: () => Effect.fail(killFailure(handle)) }),
      (line) => (line.includes("pkill") ? "exit 0" : line),
    ),
    pids,
  );

  const sandboxA = () => runtime.runSync(SandboxSpawners)("sbx-a");

  afterAll(() => runtime.dispose());

  test("reports the kill's failure once the client has not exited within its grace", async () => {
    const { kill, during } = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* sandboxA().spawn(
          ChildProcess.make("sh", ["-c", "echo started; exec sleep 30"]),
        );

        yield* started(handle);

        const kill = yield* Effect.exit(handle.kill());

        return { kill, during: pidFiles(pids) };
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(kill) ? Cause.squash(kill.cause) : undefined).toMatchObject({
      cause: { message: "Failed to kill child process" },
    });
    // A failed kill keeps the pid file, even after a delivered signal.
    expect(during).toHaveLength(1);
  }, 15_000);
});

describe("killLine", () => {
  const pids = path.join(root, "kill-pids");

  const kill = (id: string) =>
    new Promise<number | null>((resolve) =>
      spawn("sh", ["-c", killLine(id, "SIGKILL", pids)], { stdio: "ignore" }).on("exit", resolve),
    );

  test("signals a session whose leader has exited while its children run", async () => {
    mkdirSync(pids, { recursive: true });

    const marker = path.join(root, "orphan-child");

    const leader = spawn(
      "sh",
      [
        "-c",
        processLine(
          ChildProcess.make("sh", ["-c", `sleep 30 & echo $! > ${marker}; exit 0`]),
          "leader-gone",
          {},
          pids,
        ),
      ],
      { detached: true, stdio: "ignore" },
    );

    await waitFor(() => leader.exitCode !== null && existsSync(marker));

    const child = Number(readFileSync(marker, "utf8").trim());

    try {
      expect(leader.exitCode).toBe(0);
      expect(alive(child)).toBe(true);
      expect(await kill("leader-gone")).toBe(KILL_SIGNALLED);

      await waitFor(() => !alive(child));

      expect(alive(child)).toBe(false);
    } finally {
      if (alive(child)) process.kill(child, "SIGKILL");
    }
  });

  test("tells a signalled process from a record of none", async () => {
    mkdirSync(pids, { recursive: true });
    writeFileSync(path.join(pids, "gone"), "999999 1\n");

    const live = spawn(
      "sh",
      ["-c", processLine(ChildProcess.make("sleep", ["30"]), "live", {}, pids)],
      {
        detached: true,
        stdio: "ignore",
      },
    );

    await waitFor(() => existsSync(path.join(pids, "live")));

    expect(await kill("missing")).toBe(KILL_NO_RECORD);
    expect(await kill("gone")).toBe(KILL_NOT_RUNNING);
    expect(await kill("live")).toBe(KILL_SIGNALLED);

    await waitFor(() => live.exitCode !== null || live.signalCode !== null);

    expect(live.signalCode).toBe("SIGKILL");
  });

  test("does not signal a process that reused a recorded pid", async () => {
    mkdirSync(pids, { recursive: true });

    const unrelated = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });

    unrelated.unref();

    const pid = unrelated.pid ?? 0;

    writeFileSync(path.join(pids, "reused"), `${pid} 1\n`);

    // Without procfs there is no start time to compare, so the recorded pid is trusted.
    const procfs = existsSync("/proc/self/stat");

    expect(await kill("reused")).toBe(procfs ? KILL_NOT_RUNNING : KILL_SIGNALLED);

    if (procfs) {
      expect(alive(pid)).toBe(true);
      process.kill(pid, "SIGKILL");
    }
  });
});

describe("sweepEarlierBoots", () => {
  const pids = path.join(root, "pids");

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

  const sweep = (bootId: string) => sweepAs(bootId, pids);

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
