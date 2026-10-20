import { spawn } from "node:child_process";
import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

export type EntryType = "file" | "directory" | "symlink" | "other";

export interface Entry {
  readonly name: string;
  readonly type: EntryType;
}

export interface Stat {
  readonly type: EntryType;
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
}

export interface ExecOptions {
  /** Defaults to the handle's directory; a relative cwd resolves against it. */
  readonly cwd?: string;
  /** Added to the target machine's own environment. */
  readonly env?: Readonly<Record<string, string>>;
  /** Closed (EOF) when omitted. */
  readonly stdin?: string | Uint8Array | ReadableStream<Uint8Array>;
  /** Aborting sends SIGTERM to the process. */
  readonly signal?: AbortSignal;
}

export interface Execution {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  /** The exit code; 128 + n for a process killed by signal n, 127 for a missing command or cwd. */
  readonly exited: Promise<number>;
  readonly kill: (signal?: NodeJS.Signals) => void;
}

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Sandbox {
  /** True when the directory is on another machine than this plugin's process. */
  readonly remote: boolean;
  /** "local", or the Sandbox's name. */
  readonly host: string;
  /** The absolute directory this handle resolves relative paths against. */
  readonly directory: string;
  readonly read: (file: string) => Promise<Uint8Array>;
  readonly readText: (file: string) => Promise<string>;
  /** Writes the whole file, creating it if needed; parent directories must exist. */
  readonly write: (file: string, data: string | Uint8Array) => Promise<void>;
  readonly list: (directory?: string) => Promise<Entry[]>;
  /** Follows symlinks; rejects with ENOENT when the path is missing. */
  readonly stat: (file: string) => Promise<Stat>;
  /** An argv array runs without a shell; a string runs as `sh -c <string>` on the target machine. */
  readonly exec: (command: string | readonly string[], options?: ExecOptions) => Execution;
  /** `exec`, with stdout and stderr collected as text. */
  readonly run: (command: string | readonly string[], options?: ExecOptions) => Promise<RunResult>;
}

export interface ResolvedExecOptions extends ExecOptions {
  readonly cwd: string;
}

/** The machine that holds a path. Paths are absolute by the time they reach a backend. */
export interface Backend {
  readonly host: string;
  readonly remote: boolean;
  readonly read: (file: string) => Promise<Uint8Array>;
  readonly write: (file: string, bytes: Uint8Array) => Promise<void>;
  readonly list: (directory: string) => Promise<Entry[]>;
  readonly stat: (file: string) => Promise<Stat>;
  readonly exec: (argv: readonly [string, ...string[]], options: ResolvedExecOptions) => Execution;
}

function entryType(entry: Dirent | Stats): EntryType {
  if (entry.isDirectory()) return "directory";

  if (entry.isSymbolicLink()) return "symlink";

  return entry.isFile() ? "file" : "other";
}

/** A node stream as a web stream; pause/resume keeps backpressure, and a child that never started still closes. */
export function toWebStream(readable: Readable): ReadableStream<Uint8Array> {
  let done = false;

  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      const finish = (error?: Error) => {
        if (done) return;

        done = true;

        if (error) controller.error(error);
        else controller.close();
      };

      readable.on("data", (chunk: Buffer) => {
        if (done) return;

        controller.enqueue(new Uint8Array(chunk));

        if (controller.desiredSize !== null && controller.desiredSize <= 0) readable.pause();
      });

      readable.once("end", () => finish());
      readable.once("close", () => finish());
      readable.once("error", (error) => finish(error));
    },
    pull: () => void readable.resume(),
    cancel: () => {
      done = true;
      readable.destroy();
    },
  });
}

function signalNumber(signal: NodeJS.Signals | null) {
  return signal ? (os.constants.signals[signal] ?? 0) : 0;
}

function errnoCode(error: Error) {
  return "code" in error ? error.code : undefined;
}

export const localBackend: Backend = {
  host: "local",
  remote: false,
  read: async (file) => new Uint8Array(await fs.readFile(file)),
  write: (file, bytes) => fs.writeFile(file, bytes),
  list: async (directory) =>
    (await fs.readdir(directory, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      type: entryType(entry),
    })),
  stat: async (file) => {
    const info = await fs.stat(file);

    return { type: entryType(info), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode };
  },
  exec: ([command, ...args], options) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });

    if (options.stdin instanceof ReadableStream && child.stdin)
      // SAFETY: node's web and DOM ReadableStream declarations describe the same runtime object.
      Readable.fromWeb(options.stdin as import("node:stream/web").ReadableStream).pipe(child.stdin);
    else if (options.stdin !== undefined) child.stdin?.end(options.stdin);

    child.stdin?.on("error", () => {});

    const exited = new Promise<number>((resolve, reject) => {
      child.once("error", (error) => {
        // A missing command or cwd: the same 127 a shell, and therefore a Sandbox, reports.
        if (errnoCode(error) === "ENOENT") resolve(127);
        else reject(error);
      });

      child.once("close", (code, signal) => resolve(code ?? 128 + signalNumber(signal)));
    });

    options.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });

    if (!child.stdout || !child.stderr) throw new Error("spawn did not open stdout and stderr");

    return {
      stdout: toWebStream(child.stdout),
      stderr: toWebStream(child.stderr),
      exited,
      kill: (signal = "SIGTERM") => void child.kill(signal),
    };
  },
};

async function collect(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";

  for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });

  return text + decoder.decode();
}

/** Turns a backend per absolute path (the machine that holds it) into the public handle. */
export function createSandbox(directory: string, backendFor: (file: string) => Backend): Sandbox {
  const root = path.resolve(directory);
  const base = backendFor(root);
  const resolve = (file = ".") => path.resolve(root, file);

  const exec = (command: string | readonly string[], options: ExecOptions = {}): Execution => {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error("aborted");

    // A string always means `sh -c`, wherever it runs.
    const argv = Array.isArray(command) ? [...command] : ["sh", "-c", String(command)];
    const [program, ...args] = argv;

    if (program === undefined) throw new TypeError("exec needs a command");

    const cwd = resolve(options.cwd);

    return backendFor(cwd).exec([program, ...args], { ...options, cwd });
  };

  const at = (file: string | undefined) => {
    const absolute = resolve(file);

    return { absolute, backend: backendFor(absolute) };
  };

  return {
    remote: base.remote,
    host: base.host,
    directory: root,
    read: (file) => {
      const target = at(file);

      return target.backend.read(target.absolute);
    },
    readText: async (file) => {
      const target = at(file);

      return new TextDecoder().decode(await target.backend.read(target.absolute));
    },
    write: (file, data) => {
      const target = at(file);

      return target.backend.write(
        target.absolute,
        data instanceof Uint8Array ? data : new TextEncoder().encode(data),
      );
    },
    list: (file) => {
      const target = at(file);

      return target.backend.list(target.absolute);
    },
    stat: (file) => {
      const target = at(file);

      return target.backend.stat(target.absolute);
    },
    exec,
    run: async (command, options) => {
      const execution = exec(command, options);

      const [stdout, stderr, code] = await Promise.all([
        collect(execution.stdout),
        collect(execution.stderr),
        execution.exited,
      ]);

      return { code, stdout, stderr };
    },
  };
}
