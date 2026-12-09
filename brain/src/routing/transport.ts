import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  Config,
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Match,
  Schema,
  Stream,
  type Scope,
} from "effect";
import type * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import type { CommandOptions } from "effect/process/ChildProcess";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import { BrainSpawner } from "./spawner.ts";

// CONTRACT (ticket 50): the interface and service names below are shared by every slice.
// Slice A owns the implementation (layers, BrainProcess, helpers) and may add to this file,
// but must not change these shapes without the coordinator.

/** Single-quotes a value for a POSIX shell. */
export function shq(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** User-installed tools: on PATH for every transport. Host images add their own directories. */
export const USER_PATH: readonly string[] = ["$HOME/.local/bin"];

/**
 * The shell statement that puts `directories` ahead of the Sandbox's own PATH. The directories
 * are trusted configuration (they may name `$HOME`), never caller input.
 */
export function pathLine(directories: readonly string[]) {
  return `export PATH="${[...directories, "$PATH"].join(":")}"`;
}

export interface SandboxProcessOptions {
  readonly stdin?: CommandOptions["stdin"];
  readonly stdout?: CommandOptions["stdout"];
  readonly stderr?: CommandOptions["stderr"];
}

export interface TerminalRequest {
  /** The routed directory the terminal starts in, on the Sandbox. */
  readonly cwd: string;
  /** Without a command the Sandbox's login shell starts. */
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/** A program the Brain's own pty runs to attach to a terminal on the Sandbox. */
export interface TerminalProgram {
  readonly command: string;
  readonly args: string[];
}

/** `directory` could not be made a copy of the Sandbox's. */
export class SandboxSyncError extends Schema.TaggedError<SandboxSyncError>()("SandboxSyncError", {
  sandbox: Schema.String,
  directory: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `Copy of ${this.directory} from ${this.sandbox} failed: ${this.detail}`;
  }
}

/**
 * What the Brain needs from one Sandbox's host, in callers' terms. How it gets there (ssh to a
 * host alias, the Sprites exec API, this machine) belongs to the implementation.
 */
export interface SandboxTransport {
  readonly sandbox: string;
  /**
   * Runs one POSIX shell line on the Sandbox without a terminal, with the transport's tool
   * directories on PATH. stdin, stdout, stderr and the exit code pass straight through. The
   * process is bound to the scope.
   */
  readonly run: (
    line: string,
    options?: SandboxProcessOptions,
  ) => Effect.Effect<ChildProcessHandle, PlatformError.PlatformError, Scope.Scope>;
  /** The program that opens a terminal on the Sandbox for the Brain's pty. */
  readonly terminal: (request: TerminalRequest) => TerminalProgram;
  /**
   * Makes `directory` on the Brain an exact copy of the same path on the Sandbox, removing it
   * on the Brain when the Sandbox has none.
   */
  readonly pull: (directory: string) => Effect.Effect<void, SandboxSyncError>;
}

/** The transport to each Sandbox, created on first use and reused. */
export class SandboxTransports extends Context.Service<
  SandboxTransports,
  (sandbox: string) => SandboxTransport
>()("@remote-opencode/SandboxTransports") {
  /**
   * ssh to each Sandbox's host alias (the Sandbox name unless its settings say otherwise),
   * resolved by the Brain's own ssh configuration, and rsync over the same ssh for `pull`.
   * `tools` is the PATH default for Sandboxes whose settings name none.
   */
  static readonly layer = (
    ssh: (sandbox: string) => SshOptions | undefined = () => undefined,
    tools: readonly string[] = USER_PATH,
  ) => SandboxTransports.layerSsh((sandbox) => sshTarget(sandbox, ssh(sandbox), tools));

  /**
   * ssh to whatever `target` says for each Sandbox: the command, host, options and PATH
   * additions. Every ssh transport (an alias in the Brain's ssh config, a provider's network
   * address) is this Layer with its own `target`.
   */
  static readonly layerSsh = (target: (sandbox: string) => SshTarget) =>
    Layer.effect(
      SandboxTransports,
      Effect.gen(function* () {
        const spawner = yield* BrainSpawner;
        const brain = yield* BrainProcess;
        const fs = yield* FileSystem.FileSystem;

        /** Runs a command to completion, returning its exit code and trimmed stderr. */
        const completed = (command: ChildProcess.Command) =>
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(command);

            const [exitCode, stderr] = yield* Effect.all(
              [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stderr))],
              { concurrency: 2 },
            );

            return { exitCode: Number(exitCode), stderr: stderr.trim() };
          }).pipe(Effect.scoped);

        // A transport is closures over these services: nothing per Sandbox to share or cache.
        return SandboxTransports.of((sandbox): SandboxTransport => {
          const { command, host, options, path: tools } = target(sandbox);
          const toolPath = pathLine(tools);

          // Its own process group, so killing the local client takes its children with it.
          const run: SandboxTransport["run"] = (line, stdio) =>
            spawner.spawn(
              ChildProcess.make(command, ["-T", ...options, host, `${toolPath}; ${line}`], {
                ...stdio,
                detached: true,
              }),
            );

          const failed = (directory: string, detail: string) =>
            new SandboxSyncError({ sandbox, directory, detail });

          // rsync over the same ssh; a failed copy of a directory the Sandbox no longer has
          // means the Brain's copy goes too.
          const pull = (directory: string) =>
            Effect.gen(function* () {
              yield* fs.makeDirectory(path.dirname(directory), { recursive: true });

              const synced = yield* completed(
                ChildProcess.make(
                  "rsync",
                  [
                    "-a",
                    "--checksum",
                    "--delete",
                    "-e",
                    [command, "-T", ...options].map(shq).join(" "),
                    `${host}:${directory}/`,
                    `${directory}/`,
                  ],
                  { stdin: "ignore", stdout: "ignore" },
                ),
              );

              if (synced.exitCode === 0) return;

              const exists = yield* run(`test -d ${shq(directory)}`, {
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
              }).pipe(
                Effect.flatMap((handle) => handle.exitCode),
                Effect.scoped,
              );

              if (Number(exists) === 0) return yield* failed(directory, synced.stderr);

              yield* fs.remove(directory, { recursive: true, force: true });
            }).pipe(
              Effect.catchTag("PlatformError", (error) =>
                Effect.fail(failed(directory, error.message)),
              ),
            );

          return {
            sandbox,
            run,
            terminal: (request) => ({
              command,
              args: [
                "-tt",
                ...options,
                "-o",
                "LogLevel=ERROR",
                host,
                `${toolPath}; ${terminalLine(request, brain.env)}`,
              ],
            }),
            pull,
          };
        });
      }),
    );

  /**
   * This machine: each "Sandbox" is the Brain's own disk and processes run under `sh -c`, so a
   * `pull` has nothing to copy. For local development and tests.
   */
  static readonly layerLocal = Layer.effect(
    SandboxTransports,
    Effect.gen(function* () {
      const spawner = yield* BrainSpawner;
      const brain = yield* BrainProcess;
      const toolPath = pathLine(USER_PATH);

      return SandboxTransports.of((sandbox) => ({
        sandbox,
        run: (line, options) =>
          spawner.spawn(
            ChildProcess.make("sh", ["-c", `${toolPath}; ${line}`], { ...options, detached: true }),
          ),
        terminal: (request) => ({
          command: "sh",
          args: ["-c", `${toolPath}; ${terminalLine(request, brain.env)}`],
        }),
        pull: () => Effect.void,
      }));
    }),
  );
}

/** Per-Sandbox ssh settings from the routes file. */
export interface SshOptions {
  readonly command?: string | undefined;
  readonly host?: string | undefined;
  readonly options?: readonly string[] | undefined;
  /** Directories put ahead of the Sandbox's PATH; the transport's default when absent. */
  readonly path?: readonly string[] | undefined;
}

/** Everything one ssh transport needs for one Sandbox. */
export interface SshTarget {
  readonly command: string;
  readonly host: string;
  readonly options: readonly string[];
  /** Directories put ahead of the Sandbox's PATH for every line and terminal. */
  readonly path: readonly string[];
}

/** Routes-file settings, with the defaults: plain `ssh` to the Sandbox's name, in batch mode. */
export function sshTarget(
  sandbox: string,
  settings: SshOptions | undefined,
  path: readonly string[],
): SshTarget {
  return {
    command: settings?.command ?? "ssh",
    host: settings?.host ?? sandbox,
    options: settings?.options ?? DEFAULT_SSH_OPTIONS,
    path: settings?.path ?? path,
  };
}

export interface BrainProcessInfo {
  /** Tags every pid file this Brain boot leaves on a Sandbox, so a later boot can find them. */
  readonly bootId: string;
  /** The Brain's own environment; only variables a caller changed are sent to a Sandbox. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /**
   * Where Sandbox processes record their pids, on the Sandbox (`/tmp/oc-spawn`). Only a local
   * fixture whose "Sandboxes" share one disk with other Brains sets another
   * (`BRAIN_PID_DIRECTORY`), so its crash sweep cannot reach their processes.
   */
  readonly pidDirectory: string;
}

/** The Sandbox-side pid directory unless `BRAIN_PID_DIRECTORY` says otherwise. */
export const DEFAULT_PID_DIRECTORY = "/tmp/oc-spawn";

/** Every variable the configuration provider (by default the process environment) holds. */
const providerEnvironment = Effect.gen(function* () {
  const provider = yield* ConfigProvider.ConfigProvider;
  const env: Record<string, string> = {};

  // The env provider splits names on `_` into a trie; walking it visits every full name once.
  const visit = (at: ConfigProvider.Path): Effect.Effect<void, ConfigProvider.SourceError> =>
    provider.load(at).pipe(
      Effect.flatMap((node) => {
        if (!node) return Effect.void;

        if (node.value !== undefined && at.length > 0) env[at.join("_")] = node.value;

        const children: ConfigProvider.Path = Match.value(node).pipe(
          Match.tag("Record", (record) => [...record.keys]),
          Match.tag("Array", (array) => Array.from({ length: array.length }, (_, index) => index)),
          Match.orElse(() => []),
        );

        return Effect.forEach(children, (child) => visit([...at, child]), { discard: true });
      }),
    );

  yield* visit([]);

  return env;
});

/** Facts about this Brain process that routed code depends on. */
export class BrainProcess extends Context.Service<BrainProcess, BrainProcessInfo>()(
  "@remote-opencode/BrainProcess",
) {
  /** A fresh boot ID and the Brain's own environment, read once. */
  static readonly layer = Layer.effect(
    BrainProcess,
    Effect.gen(function* () {
      const env = yield* providerEnvironment.pipe(Effect.orDie);

      const pidDirectory = yield* Config.String("BRAIN_PID_DIRECTORY").pipe(
        Config.withDefault(DEFAULT_PID_DIRECTORY),
        Effect.orDie,
      );

      return BrainProcess.of({ bootId: randomUUID().slice(0, 8), env, pidDirectory });
    }),
  );

  /** Fixed values, so tests can predict pid files and environment forwarding. */
  static readonly layerTest = (
    info: Omit<BrainProcessInfo, "pidDirectory"> & { readonly pidDirectory?: string },
  ) =>
    Layer.succeed(BrainProcess, BrainProcess.of({ pidDirectory: DEFAULT_PID_DIRECTORY, ...info }));
}

const SKIPPED_ENV = new Set([
  "PATH",
  "HOME",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "_",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
]);

/**
 * `env NAME='value' ` for the variables a caller added or changed relative to the Brain's own
 * environment; the Sandbox keeps its own PATH, HOME and TMPDIR.
 */
export function envPrefix(
  env: Readonly<Record<string, string | undefined>> | undefined,
  brain: Readonly<Record<string, string | undefined>>,
) {
  const exports = Object.entries(env ?? {})
    .filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(entry[0]) &&
        !SKIPPED_ENV.has(entry[0]) &&
        brain[entry[0]] !== entry[1],
    )
    .map(([key, value]) => `${key}=${shq(value)}`);

  return exports.length ? `env ${exports.join(" ")} ` : "";
}

/**
 * The line a terminal runs on the Sandbox: the requested program, or the Sandbox's login shell
 * (the Brain's configured shell path need not exist there), in the routed cwd.
 */
function terminalLine(request: TerminalRequest, brain: BrainProcessInfo["env"]) {
  const program = request.command
    ? [request.command, ...(request.args ?? [])].map(shq).join(" ")
    : '"${SHELL:-bash}" -l';

  return `cd -- ${shq(request.cwd)} && exec ${envPrefix(request.env, brain)}${program}`;
}

const DEFAULT_SSH_OPTIONS = ["-o", "BatchMode=yes"];
