import os from "node:os";
import { Deferred, Effect, Fiber, FiberSet, FileSystem, Layer, Option, Ref, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as Spawner from "effect/process/ChildProcessSpawner";
import * as PlatformError from "effect/PlatformError";
import type {
  Backend,
  Entry,
  EntryType,
  ExecOptions,
  ResolvedExecOptions,
  Stat,
} from "@remote-opencode/sandbox/core";
import { localBackend } from "@remote-opencode/sandbox/core";
import { installSandboxBackends } from "../sandbox-module.ts";
import { errnoOf, SandboxFileBackend } from "../files/sandbox-files.ts";
import { SandboxRouter } from "./router.ts";
import { SandboxSpawners } from "./spawner.ts";

const entryTypes = new Map<FileSystem.File.Type, EntryType>([
  ["File", "file"],
  ["Directory", "directory"],
  ["SymbolicLink", "symlink"],
]);

/** A `SandboxFiles` failure as node would raise it (`code`, `syscall`, `path`). */
function nodeError(error: PlatformError.PlatformError) {
  const errno = errnoOf(error);

  return Object.assign(
    new Error(errno.code ? `${errno.code}: ${error.message}` : error.message),
    errno,
  );
}

function stdinStream(
  input: NonNullable<ExecOptions["stdin"]>,
): Stream.Stream<Uint8Array, PlatformError.PlatformError> {
  if (input instanceof ReadableStream)
    return Stream.fromReadableStream({
      evaluate: () => input,
      onError: (cause) =>
        PlatformError.badArgument({
          module: "Sandbox",
          method: "exec",
          description: `stdin stream failed: ${String(cause)}`,
        }),
    });

  return Stream.make(input instanceof Uint8Array ? input : new TextEncoder().encode(input));
}

function signalExit(error: PlatformError.PlatformError) {
  const signal = /signal: '(\w+)'/.exec(`${error.message} ${String(error.cause)}`)?.[1];

  if (!signal || !(signal in os.constants.signals)) return undefined;

  // SAFETY: membership in os.constants.signals was checked above.
  return 128 + os.constants.signals[signal as NodeJS.Signals];
}

/** One started process on a Sandbox, in Effect terms. */
interface Started {
  readonly stdout: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
  readonly stderr: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
  /** 128 + n for a process killed by signal n, as a shell reports it. */
  readonly exited: Effect.Effect<number, PlatformError.PlatformError>;
  /** Signals the process once; later calls do nothing. */
  readonly kill: (signal: NodeJS.Signals) => Effect.Effect<void>;
}

/** One Sandbox's `Backend` operations, in Effect terms; failures carry node's errno fields. */
interface Operations {
  readonly read: (file: string) => Effect.Effect<Uint8Array, Error>;
  readonly write: (file: string, bytes: Uint8Array) => Effect.Effect<void, Error>;
  readonly list: (directory: string) => Effect.Effect<Entry[], Error>;
  readonly stat: (file: string) => Effect.Effect<Stat, Error>;
  readonly exec: (
    argv: readonly [string, ...string[]],
    options: ResolvedExecOptions,
  ) => Effect.Effect<Started>;
}

/**
 * Routes the plugins' `@remote-opencode/sandbox` module: Sandbox paths go to that Sandbox's file
 * backend and process spawner, the rest stay local. Processes run in the layer's scope; closing
 * it stops them and restores the local-only selection.
 */
export const SandboxModuleLive: Layer.Layer<
  never,
  never,
  SandboxRouter | SandboxFileBackend | SandboxSpawners
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* SandboxRouter;
    const files = yield* SandboxFileBackend;
    const spawners = yield* SandboxSpawners;
    const processes = yield* FiberSet.make<number, PlatformError.PlatformError>();
    const context = yield* Effect.context<never>();

    const start = Effect.fn("SandboxModule.exec")(function* (
      sandbox: string,
      [program, ...args]: readonly [string, ...string[]],
      options: ResolvedExecOptions,
    ) {
      const command = ChildProcess.make(program, args, {
        cwd: options.cwd,
        env: options.env,
        extendEnv: true,
        stdin: options.stdin === undefined ? "ignore" : stdinStream(options.stdin),
      });

      const handle = yield* Deferred.make<
        Spawner.ChildProcessHandle,
        PlatformError.PlatformError
      >();

      const killed = yield* Ref.make(false);

      const running = yield* Effect.gen(function* () {
        const spawned = yield* spawners(sandbox)
          .spawn(command)
          .pipe(Effect.onError((cause) => Deferred.failCause(handle, cause)));

        yield* Deferred.succeed(handle, spawned);

        return yield* spawned.exitCode.pipe(
          Effect.map(Number),
          // A killed process fails exitCode; report it as a shell would (128 + signal).
          Effect.catch((error) => {
            const code = signalExit(error);

            return code === undefined ? Effect.fail(error) : Effect.succeed(code);
          }),
        );
      }).pipe(Effect.ensuring(Deferred.interrupt(handle)), Effect.scoped, FiberSet.run(processes));

      const output = (
        pick: (
          spawned: Spawner.ChildProcessHandle,
        ) => Stream.Stream<Uint8Array, PlatformError.PlatformError>,
      ) => Stream.unwrap(Effect.map(Deferred.await(handle), pick));

      const started: Started = {
        stdout: output((spawned) => spawned.stdout),
        stderr: output((spawned) => spawned.stderr),
        exited: Fiber.join(running),
        kill: (signal) =>
          Ref.getAndSet(killed, true).pipe(
            Effect.flatMap((already) =>
              already
                ? Effect.void
                : Deferred.await(handle).pipe(
                    Effect.flatMap((spawned) => spawned.kill({ killSignal: signal })),
                  ),
            ),
            Effect.ignore,
          ),
      };

      return started;
    });

    const operations = (sandbox: string): Operations => {
      const sandboxFiles = files(sandbox);

      return {
        read: (file) => sandboxFiles.readFile(file).pipe(Effect.mapError(nodeError)),
        write: (file, bytes) =>
          sandboxFiles.writeFile(file, bytes).pipe(Effect.mapError(nodeError)),
        list: (directory) =>
          sandboxFiles.readDirectoryEntries(directory).pipe(
            Effect.map((entries) =>
              entries.map((entry) => ({
                name: entry.name,
                type: entryTypes.get(entry.type) ?? "other",
              })),
            ),
            Effect.mapError(nodeError),
          ),
        stat: (file) =>
          sandboxFiles.stat(file).pipe(
            Effect.map((info) => ({
              type: entryTypes.get(info.type) ?? "other",
              size: Number(info.size),
              mtimeMs: Option.getOrElse(
                Option.map(info.mtime, (date) => date.getTime()),
                () => 0,
              ),
              mode: info.mode,
            })),
            Effect.mapError(nodeError),
          ),
        exec: (argv, options) => start(sandbox, argv, options),
      };
    };

    // effect-boundary: the portable @remote-opencode/sandbox Backend is Promise-based and chosen synchronously per path
    const backendFor = (file: string): Backend => {
      const runPromise = Effect.runPromiseWith(context);
      const runSync = Effect.runSyncWith(context);
      const sandbox = runSync(router.sandboxFor(file));

      if (!sandbox) return localBackend;

      const on = operations(sandbox);

      return {
        host: sandbox,
        remote: true,
        read: (path) => runPromise(on.read(path)),
        write: (path, bytes) => runPromise(on.write(path, bytes)),
        list: (directory) => runPromise(on.list(directory)),
        stat: (path) => runPromise(on.stat(path)),
        exec: (argv, options) => {
          const started = runSync(on.exec(argv, options));

          const kill = (signal: NodeJS.Signals = "SIGTERM") =>
            void runPromise(started.kill(signal));

          options.signal?.addEventListener("abort", () => kill(), { once: true });

          return {
            stdout: Stream.toReadableStreamWith(started.stdout, context),
            stderr: Stream.toReadableStreamWith(started.stderr, context),
            exited: runPromise(started.exited),
            kill,
          };
        },
      };
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => installSandboxBackends(backendFor)),
      () => Effect.sync(() => installSandboxBackends(() => localBackend)),
    );
  }),
);
