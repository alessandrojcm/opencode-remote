import { randomUUID } from "node:crypto";
import {
  Context,
  Deferred,
  Effect,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { CrossSpawnSpawner, KilledBySignal } from "@opencode/util/cross-spawn-spawner";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import * as PlatformError from "effect/PlatformError";
import { SandboxRouter } from "./router.ts";
import { plainEnv, plainWord } from "./words.ts";
import {
  BrainProcess,
  DEFAULT_PID_DIRECTORY,
  envPrefix,
  SANDBOX_PATH,
  shq,
  SandboxTransports,
} from "./transport.ts";

export type SpawnerService = Spawner.ChildProcessSpawner["Service"];

/**
 * Every Sandbox process writes `<pid> <start time>` to `<pid directory>/<bootId>-<uuid>` before it
 * `exec`s, so `kill` can signal the remote session and a later Brain boot can find what this
 * one left behind (`sweepLine`). The file is removed once the process is known to be done or
 * signalled, and kept when a stop cannot reach the Sandbox, for a later stop or that sweep. The
 * start time (`/proc/<pid>/stat` field 22, empty where there is no procfs) survives the `exec`,
 * so a sweep can tell the recorded process from a later one that reused its pid.
 *
 * `RECORD_START` reads field 22 of the shell's own `/proc/$$/stat` with builtins only; a
 * shell's command name has no spaces, so plain field splitting is exact.
 */
const RECORD_START = `s=; [ -r /proc/$$/stat ] && read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ s _ < /proc/$$/stat`;

function shellLine(command: ChildProcess.StandardCommand) {
  const shell = command.options.shell;
  const program = shell === true ? "sh" : shell;
  const words = [command.command, ...command.args.map((arg) => plainWord(arg))];

  if (!program) return words.map(shq).join(" ");

  return `${shq(program)} -c ${shq(words.join(" "))}`;
}

/**
 * The shell line for one process on a Sandbox: pid file, cwd, then `exec` with the variables
 * the command changed relative to `brainEnv`, the Brain's own environment.
 */
export function processLine(
  command: ChildProcess.StandardCommand,
  id: string,
  brainEnv: Readonly<Record<string, string | undefined>> = {},
  pidDirectory: string = DEFAULT_PID_DIRECTORY,
) {
  const cwd = command.options.cwd;
  const directory = shq(pidDirectory);

  return [
    `mkdir -p ${directory} && ${RECORD_START}; echo "$$ $s" > ${directory}/${id}`,
    SANDBOX_PATH,
    cwd ? `cd -- ${shq(cwd)} || exit 127` : undefined,
    `exec ${envPrefix(plainEnv(command.options.env), brainEnv)}${shellLine(command)}`,
  ]
    .filter((part) => part !== undefined)
    .join("; ");
}

/** `killLine`'s status when it signalled the recorded process session. */
export const KILL_SIGNALLED = 0;

/**
 * `killLine`'s status when the record names nothing left to stop: a pid that now
 * belongs to a different process (its start time changed, as in `sweepLine`), or a dead pid
 * whose session and group have no members left. Any other status, ssh's 255 included, leaves the
 * recorded process's state unknown.
 */
export const KILL_NOT_RUNNING = 3;

/**
 * `killLine`'s status when there is no pid file: the process already finished and was
 * forgotten, or has not recorded itself yet (it writes the file before it `exec`s).
 */
export const KILL_NO_RECORD = 5;

/**
 * Signals the whole remote session of a process (Linux `pkill -s`; a group kill elsewhere),
 * exiting `KILL_SIGNALLED`, `KILL_NOT_RUNNING` or `KILL_NO_RECORD`. A reused pid is never signalled. The session
 * is signalled even when its leader has exited, since its children may still run in it (Linux
 * does not reuse a pid while it still names a live session or group). Only when nothing could be
 * signalled and the pid is gone is the process known to be finished; a pid still present after a
 * failed signal is unknown.
 */
export function killLine(id: string, signal: string, pidDirectory: string = DEFAULT_PID_DIRECTORY) {
  const name = signal.replace(/^SIG/, "");

  return [
    `p=; s=; read -r p s < ${shq(pidDirectory)}/${id} 2>/dev/null; [ -n "$p" ] || exit ${KILL_NO_RECORD}`,
    `now=$(sed 's/.*) //' /proc/"$p"/stat 2>/dev/null | cut -d' ' -f20)`,
    `[ -z "$s" ] || [ -z "$now" ] || [ "$s" = "$now" ] || exit ${KILL_NOT_RUNNING}`,
    `{ pkill -${name} -s "$p" 2>/dev/null || kill -${name} -- -"$p" 2>/dev/null; } && exit ${KILL_SIGNALLED}`,
    `kill -0 "$p" 2>/dev/null || [ -d /proc/"$p" ] || exit ${KILL_NOT_RUNNING}`,
    `exit 4`,
  ].join("; ");
}

/**
 * Kills the process session of every pid file an earlier Brain boot left in `pidDirectory`,
 * removes those files and prints how many sessions it killed. Run once per Sandbox at startup,
 * before interrupted turns resume, so a resumed turn never runs beside the command it
 * interrupted. A file whose pid now belongs to a different process (its start time changed)
 * is removed without a kill; this boot's own files are left alone.
 */
export function sweepLine(bootId: string, pidDirectory: string = DEFAULT_PID_DIRECTORY) {
  const directory = shq(pidDirectory);

  return [
    `cd ${directory} 2>/dev/null || { echo 0; exit 0; }; n=0`,
    `for f in *; do [ -f "$f" ] || continue; case "$f" in ${shq(bootId)}-*) continue;; esac`,
    `p=; s=; read -r p s < "$f" 2>/dev/null`,
    `if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then now=$(sed 's/.*) //' /proc/"$p"/stat 2>/dev/null | cut -d' ' -f20)`,
    `if [ -z "$s" ] || [ -z "$now" ] || [ "$s" = "$now" ]; then { pkill -KILL -s "$p" 2>/dev/null || kill -KILL -- -"$p" 2>/dev/null; } && n=$((n+1)); fi; fi`,
    `rm -f -- "$f"; done; echo $n`,
  ].join("; ");
}

/** What a sweep of one Sandbox found: the process sessions earlier boots left running. */
export class SandboxSweepError extends Schema.TaggedError<SandboxSweepError>()(
  "SandboxSweepError",
  { sandbox: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `Sweeping earlier boots' processes on ${this.sandbox} failed: ${this.detail}`;
  }
}

/**
 * Stops every Sandbox command an earlier Brain boot left running on `sandbox` (`sweepLine`
 * over its transport) and returns how many process sessions it killed.
 */
export const sweepEarlierBoots = Effect.fn("SandboxSpawners.sweepEarlierBoots")(function* (
  sandbox: string,
) {
  const transports = yield* SandboxTransports;
  const brain = yield* BrainProcess;

  const swept = yield* Effect.gen(function* () {
    const handle = yield* transports(sandbox).run(sweepLine(brain.bootId, brain.pidDirectory), {
      stdin: "ignore",
      stderr: "ignore",
    });

    const [exitCode, stdout] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))],
      { concurrency: 2 },
    );

    return { exitCode: Number(exitCode), stdout: stdout.trim() };
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) => new SandboxSweepError({ sandbox, detail: error.message })),
  );

  // Login shells may print banners first; the count is the last line.
  const killed = Number(swept.stdout.split("\n").at(-1));

  if (swept.exitCode !== 0 || !Number.isInteger(killed))
    return yield* new SandboxSweepError({
      sandbox,
      detail: `exit ${swept.exitCode}, output ${JSON.stringify(swept.stdout)}`,
    });

  return killed;
});

/**
 * OpenSSH's own failure status. It also exits with it when the remote command dies by a signal,
 * which is how a `kill` that reached the remote session usually ends.
 */
const SSH_FAILURE = 255;

/**
 * How long a remote stop (`killLine` over the transport) and a pid-file removal may take. Scope
 * release runs them, so an unreachable Sandbox must not hold it up: past this the process's
 * state is unknown and its pid file stays for a later stop or the next boot's sweep.
 */
const REMOTE_STOP_TIMEOUT = "5 seconds";

/**
 * How long a client whose kill failed after the remote signal landed may take to report its
 * exit. CrossSpawnSpawner gives an exited process's stdio 1 second to close before it ends the
 * output and settles the exit, so a client that has exited settles well within this.
 */
const CLIENT_EXIT_GRACE = "2 seconds";

/** What a remote stop learnt about the recorded process. */
type RemoteStop = "signalled" | "not running" | "no record" | "unknown";

function remoteStop(status: number | undefined): RemoteStop {
  if (status === KILL_SIGNALLED) return "signalled";

  if (status === KILL_NOT_RUNNING) return "not running";

  return status === KILL_NO_RECORD ? "no record" : "unknown";
}

/** CrossSpawnSpawner's tag for a signal kill (no errno). */
const killedReason: PlatformError.SystemErrorTag = "Unknown";

/** The failure the Brain's own spawner reports for a process killed by `signal`. */
function killedBySignal(command: ChildProcess.StandardCommand, signal: ChildProcess.Signal) {
  return PlatformError.systemError({
    _tag: killedReason,
    module: "ChildProcess",
    method: "exitCode",
    // As CrossSpawnSpawner formats it; `String` keeps a Redacted argument hidden.
    pathOrDescriptor: [command.command, ...command.args].map(String).join(" "),
    cause: new KilledBySignal(signal),
  });
}

function pipedRefusal(sandbox: string) {
  return `Piped commands are not supported on Sandbox ${sandbox}`;
}

const QUIET = { stdin: "ignore", stdout: "ignore", stderr: "ignore" } as const;

/** The Brain's own spawner, exactly as stock OpenCode builds it. */
export class BrainSpawner extends Context.Service<BrainSpawner, SpawnerService>()(
  "@remote-opencode/BrainSpawner",
) {
  static layer = Layer.effect(
    BrainSpawner,
    Effect.gen(function* () {
      return yield* ChildProcessSpawner;
    }).pipe(Effect.provide(LayerNode.compile(CrossSpawnSpawner.node))),
  );
}

/**
 * One process spawner per Sandbox. Each process runs through the Sandbox's transport, with
 * stdin, stdout, stderr and the exit code passed straight through. Ending the transport's
 * local side does not necessarily stop the remote command, so `kill` and closing the process's
 * scope both signal the remote session first. Finished pid files are removed through the
 * Sandbox's file backend.
 */
export class SandboxSpawners extends Context.Service<
  SandboxSpawners,
  (sandbox: string) => SpawnerService
>()("@remote-opencode/SandboxSpawners") {
  static layer = Layer.effect(
    SandboxSpawners,
    Effect.gen(function* () {
      const transports = yield* SandboxTransports;
      const files = yield* SandboxFileBackend;
      const brain = yield* BrainProcess;
      // Pid-file removals outlive the process handle but not the Layer.
      const cleanups = yield* FiberSet.make();

      // Every spawner is closures over the services above: nothing per Sandbox to share.
      return SandboxSpawners.of((sandbox) => {
        const transport = transports(sandbox);

        /** Runs one line to completion within the stop timeout: its exit status, if any. */
        const runLine = (line: string) =>
          transport.run(line, QUIET).pipe(
            Effect.flatMap((handle) => handle.exitCode),
            Effect.scoped,
            Effect.map(Number),
            Effect.timeoutOption(REMOTE_STOP_TIMEOUT),
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );

        const spawn: SpawnerService["spawn"] = (command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command))
              return yield* PlatformError.badArgument({
                module: "ChildProcess",
                method: "spawn",
                description: pipedRefusal(sandbox),
              });

            const id = `${brain.bootId}-${randomUUID()}`;

            const handle = yield* transport.run(
              processLine(command, id, brain.env, brain.pidDirectory),
              {
                stdin: command.options.stdin,
                stdout: command.options.stdout,
                stderr: command.options.stderr,
              },
            );

            // Whether the pid file is gone: only once the remote process is known to be done.
            let forgotten = false;
            // The signal a remote stop delivered, so the ssh client's 255 reads as that kill.
            let killedWith: ChildProcess.Signal | undefined;
            /*
             * The stop in flight, if any. Its signal can end the client before the stop itself
             * reports, so a 255 waits for it (bounded by `REMOTE_STOP_TIMEOUT`) before reading.
             */
            let stopping: Effect.Effect<void> = Effect.void;

            /** Removes the pid file, in the Layer's scope, so callers never wait for it. */
            const forget = Effect.suspend(() => {
              if (forgotten) return Effect.void;

              forgotten = true;

              return FiberSet.run(
                cleanups,
                files(sandbox)
                  .remove(`${brain.pidDirectory}/${id}`, { force: true })
                  .pipe(Effect.timeoutOption(REMOTE_STOP_TIMEOUT), Effect.ignore),
              ).pipe(Effect.asVoid);
            });

            /** Signals the remote session within `REMOTE_STOP_TIMEOUT`; what it learnt. */
            /** Runs the kill line and decides `killedWith` from what it learnt. */
            const deliver = Effect.fn("SandboxSpawners.deliver")(function* (
              signal: ChildProcess.Signal,
              unrecorded: boolean,
            ) {
              const stop = remoteStop(yield* runLine(killLine(id, signal, brain.pidDirectory)));

              /*
               * The signal reached the process, or it has not recorded itself yet, so only this
               * stop ending its client (the kill, or the transport's release) can end it.
               */
              if (stop === "signalled" || (stop === "no record" && unrecorded)) killedWith = signal;

              return stop;
            });

            /** Signals the remote session within `REMOTE_STOP_TIMEOUT`; what it learnt. */
            const stopRemote = Effect.fn("SandboxSpawners.stopRemote")(function* (
              signal: ChildProcess.Signal,
            ) {
              // A missing pid file this handle never removed has not been written yet.
              const unrecorded = !forgotten;
              const reported = yield* Deferred.make<void>();

              stopping = Deferred.await(reported);

              // `reported` completes only after `killedWith` is decided, whatever happens.
              return yield* deliver(signal, unrecorded).pipe(
                Effect.ensuring(Deferred.succeed(reported, undefined)),
              );
            });

            /** A 255 waits for the stop in flight, which decides whether it was a kill. */
            const awaitStopFor = (code: Spawner.ExitCode) =>
              Number(code) === SSH_FAILURE ? Effect.suspend(() => stopping) : Effect.void;

            /** Forgets the pid file unless the stop left the process's state unknown. */
            const settle = (stop: RemoteStop) =>
              stop === "unknown"
                ? Effect.logWarning("Sandbox process state unknown; keeping its pid file", {
                    sandbox,
                    id,
                  })
                : forget;

            /**
             * The local client's kill failed. After a remote signal landed, the client may have
             * exited before its stdio closed (so `isRunning` can still say true): give its exit
             * `CLIENT_EXIT_GRACE` to settle, as a successful kill would have waited for it, and
             * report the kill's failure if it does not. Otherwise the failure stands unless the
             * client is observably gone.
             */
            const afterFailedClientKill =
              (stop: RemoteStop) => (error: PlatformError.PlatformError) =>
                stop === "signalled"
                  ? handle.exitCode.pipe(
                      Effect.exit,
                      Effect.timeoutOption(CLIENT_EXIT_GRACE),
                      Effect.flatMap((exit) =>
                        Option.isSome(exit) ? Effect.void : Effect.fail(error),
                      ),
                    )
                  : Effect.flatMap(handle.isRunning, (running) =>
                      running ? Effect.fail(error) : Effect.void,
                    );

            /*
             * Closing the scope releases only the transport's local client, which does not stop
             * the remote command (an ssh client's remote command keeps running), and a client that
             * has ended says nothing about the remote command either. Added after the transport's
             * own finalizer, so it runs first: unless the process is known to be done, stop the
             * remote session, bounded by `REMOTE_STOP_TIMEOUT`.
             */
            yield* Effect.addFinalizer(() =>
              forgotten
                ? Effect.void
                : stopRemote(command.options.killSignal ?? "SIGTERM").pipe(Effect.flatMap(settle)),
            );

            return Spawner.makeHandle({
              pid: handle.pid,
              /*
               * A status other than ssh's 255 is the remote command's own exit, so it is done.
               * A 255 or a failed client leaves it unknown, and scope release checks.
               */
              exitCode: handle.exitCode.pipe(
                Effect.tap(awaitStopFor),
                Effect.flatMap((code) =>
                  killedWith !== undefined && Number(code) === SSH_FAILURE
                    ? Effect.fail(killedBySignal(command, killedWith))
                    : Effect.succeed(code),
                ),
                Effect.tap((code) => (Number(code) === SSH_FAILURE ? Effect.void : forget)),
              ),
              isRunning: handle.isRunning,
              kill: (killOptions) =>
                Effect.gen(function* () {
                  const signal = killOptions?.killSignal ?? command.options.killSignal ?? "SIGTERM";
                  const stop = yield* stopRemote(signal);

                  yield* handle.kill(killOptions).pipe(Effect.catch(afterFailedClientKill(stop)));
                  // A failed kill keeps the pid file, so scope release or a sweep can still stop it.
                  yield* settle(stop);
                }),
              stdin: handle.stdin,
              stdout: handle.stdout,
              stderr: handle.stderr,
              all: handle.all,
              getInputFd: handle.getInputFd,
              getOutputFd: handle.getOutputFd,
              unref: handle.unref,
            });
          });

        return Spawner.make(spawn);
      });
    }),
  );

  /**
   * Each Sandbox's processes run directly on the Brain's own spawner with the command's cwd,
   * environment and stdio: no shell line, pid file or transport. It keeps the production
   * contract: piped commands are refused, and a missing cwd exits 127 (what the production
   * line's `cd … || exit 127` does) instead of failing the spawn.
   */
  static layerTest = Layer.effect(
    SandboxSpawners,
    Effect.gen(function* () {
      const local = yield* BrainSpawner;
      const fs = yield* FileSystem.FileSystem;

      return SandboxSpawners.of((sandbox) => {
        const spawn: SpawnerService["spawn"] = (command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command))
              return yield* PlatformError.badArgument({
                module: "ChildProcess",
                method: "spawn",
                description: pipedRefusal(sandbox),
              });

            const cwd = command.options.cwd;

            if (cwd && !(yield* fs.exists(cwd).pipe(Effect.orElseSucceed(() => false))))
              return yield* local.spawn(
                ChildProcess.make("sh", ["-c", "exit 127"], {
                  stdin: command.options.stdin,
                  stdout: command.options.stdout,
                  stderr: command.options.stderr,
                }),
              );

            return yield* local.spawn(command);
          });

        return Spawner.make(spawn);
      });
    }),
  );
}

/** Sends each process to its Sandbox when the router says so, otherwise to the Brain. */
export class RoutedSpawner extends Context.Service<RoutedSpawner, SpawnerService>()(
  "@remote-opencode/RoutedSpawner",
) {
  static layer = Layer.effect(
    RoutedSpawner,
    Effect.gen(function* () {
      const local = yield* BrainSpawner;
      const router = yield* SandboxRouter;
      const remote = yield* SandboxSpawners;

      return RoutedSpawner.of(
        Spawner.make((command) =>
          router
            .commandSandbox(command)
            .pipe(
              Effect.flatMap((sandbox) =>
                sandbox ? remote(sandbox).spawn(command) : local.spawn(command),
              ),
            ),
        ),
      );
    }),
  );
}

/** Replaces `CrossSpawnSpawner.node` with the routed spawner. */
export const routedSpawnerReplacement = Effect.gen(function* () {
  const routed = yield* RoutedSpawner;

  return CrossSpawnSpawner.node.replace(Layer.succeed(ChildProcessSpawner, routed));
});
