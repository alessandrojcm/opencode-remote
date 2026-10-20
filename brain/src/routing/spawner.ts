import { randomUUID } from "node:crypto";
import { Context, Effect, FiberSet, FileSystem, Layer } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { CrossSpawnSpawner, KilledBySignal } from "@opencode/util/cross-spawn-spawner";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import * as PlatformError from "effect/PlatformError";
import { SandboxRouter } from "./router.ts";
import { BrainProcess, envPrefix, SANDBOX_PATH, shq, SandboxTransports } from "./transport.ts";

export type SpawnerService = Spawner.ChildProcessSpawner["Service"];

/**
 * Every Sandbox process writes its shell's pid to `<PID_DIRECTORY>/<bootId>-<uuid>` before it
 * `exec`s, so `kill` can signal the remote session and a later Brain boot can find what this
 * one left behind. The file is removed when the process finishes.
 */
export const PID_DIRECTORY = "/tmp/oc-spawn";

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
) {
  const cwd = command.options.cwd;

  return [
    `mkdir -p ${PID_DIRECTORY} && echo $$ > ${PID_DIRECTORY}/${id}`,
    SANDBOX_PATH,
    cwd ? `cd -- ${shq(cwd)} || exit 127` : undefined,
    `exec ${envPrefix(command.options.env, brainEnv)}${shellLine(command)}`,
  ]
    .filter((part) => part !== undefined)
    .join("; ");
}

/** Signals the whole remote session of a process (Linux `pkill -s`; a group kill elsewhere). */
export function killLine(id: string, signal: string) {
  const name = signal.replace(/^SIG/, "");

  return `p=$(cat ${PID_DIRECTORY}/${id} 2>/dev/null) && { pkill -${name} -s "$p" 2>/dev/null || kill -${name} -- -"$p" 2>/dev/null; }; true`;
}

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

            const handle = yield* transport.run(processLine(command, id, brain.env), {
              stdin: command.options.stdin,
              stdout: command.options.stdout,
              stderr: command.options.stderr,
            });

            let finished = false;
            // The signal this handle was killed with, so the ssh client's exit reads as a kill.
            let killedWith: ChildProcess.Signal | undefined;

            const forget = Effect.suspend(() => {
              if (finished) return Effect.void;

              finished = true;

              return FiberSet.run(
                cleanups,
                files(sandbox)
                  .remove(`${PID_DIRECTORY}/${id}`, { force: true })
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

                  return runLine(killLine(id, signal));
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
