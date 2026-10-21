import { randomUUID } from "node:crypto";
import { Context, Effect, FiberSet, FileSystem, Layer, Schema, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { CrossSpawnSpawner, KilledBySignal } from "@opencode/util/cross-spawn-spawner";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import * as PlatformError from "effect/PlatformError";
import { SandboxRouter } from "./router.ts";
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
 * one left behind (`sweepLine`). The file is removed when the process finishes. The start time
 * (`/proc/<pid>/stat` field 22, empty where there is no procfs) survives the `exec`, so a sweep
 * can tell the recorded process from a later one that reused its pid.
 *
 * `RECORD_START` reads field 22 of the shell's own `/proc/$$/stat` with builtins only; a
 * shell's command name has no spaces, so plain field splitting is exact.
 */
const RECORD_START = `s=; [ -r /proc/$$/stat ] && read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ s _ < /proc/$$/stat`;

function shellLine(command: ChildProcess.StandardCommand) {
  const shell = command.options.shell;
  const program = shell === true ? "sh" : shell;

  if (!program) return [command.command, ...command.args].map(shq).join(" ");

  return `${shq(program)} -c ${shq([command.command, ...command.args].join(" "))}`;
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
    `exec ${envPrefix(command.options.env, brainEnv)}${shellLine(command)}`,
  ]
    .filter((part) => part !== undefined)
    .join("; ");
}

/** Signals the whole remote session of a process (Linux `pkill -s`; a group kill elsewhere). */
export function killLine(id: string, signal: string, pidDirectory: string = DEFAULT_PID_DIRECTORY) {
  const name = signal.replace(/^SIG/, "");

  return `read -r p _ < ${shq(pidDirectory)}/${id} 2>/dev/null && [ -n "$p" ] && { pkill -${name} -s "$p" 2>/dev/null || kill -${name} -- -"$p" 2>/dev/null; }; true`;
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

/** CrossSpawnSpawner's tag for a signal kill (no errno). */
const killedReason: PlatformError.SystemErrorTag = "Unknown";

/** The failure the Brain's own spawner reports for a process killed by `signal`. */
function killedBySignal(command: ChildProcess.StandardCommand, signal: ChildProcess.Signal) {
  return PlatformError.systemError({
    _tag: killedReason,
    module: "ChildProcess",
    method: "exitCode",
    pathOrDescriptor: [command.command, ...command.args].join(" "),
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
 * local side does not necessarily stop the remote command, so `kill` signals the remote
 * session first. Finished pid files are removed through the Sandbox's file backend.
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

        const runLine = (line: string) =>
          transport.run(line, QUIET).pipe(
            Effect.flatMap((handle) => handle.exitCode),
            Effect.scoped,
            Effect.ignore,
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

            let finished = false;
            // The signal this handle was killed with, so the ssh client's exit reads as a kill.
            let killedWith: ChildProcess.Signal | undefined;

            const forget = Effect.suspend(() => {
              if (finished) return Effect.void;

              finished = true;

              return FiberSet.run(
                cleanups,
                files(sandbox)
                  .remove(`${brain.pidDirectory}/${id}`, { force: true })
                  .pipe(Effect.ignore),
              ).pipe(Effect.asVoid);
            });

            // The remote kill usually ends the ssh client first; one already gone was killed.
            const tolerateEndedClient = (error: PlatformError.PlatformError) =>
              Effect.flatMap(handle.isRunning, (running) =>
                running ? Effect.fail(error) : Effect.void,
              );

            return Spawner.makeHandle({
              pid: handle.pid,
              exitCode: handle.exitCode.pipe(
                Effect.flatMap((code) =>
                  killedWith !== undefined && Number(code) === SSH_FAILURE
                    ? Effect.fail(killedBySignal(command, killedWith))
                    : Effect.succeed(code),
                ),
                Effect.ensuring(forget),
              ),
              isRunning: handle.isRunning,
              kill: (killOptions) =>
                Effect.suspend(() => {
                  const signal = killOptions?.killSignal ?? command.options.killSignal ?? "SIGTERM";

                  killedWith = signal;

                  return runLine(killLine(id, signal, brain.pidDirectory));
                }).pipe(
                  Effect.andThen(handle.kill(killOptions).pipe(Effect.catch(tolerateEndedClient))),
                  Effect.ensuring(forget),
                ),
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
