/**
 * `@remote-opencode/sandbox`: the files and processes of the machine that holds
 * a directory. Under stock OpenCode that is this machine (`remote: false`).
 * Under remote-opencode a Project's directory lives on its Sandbox, and the same
 * calls run there (`remote: true`).
 *
 * Relative paths and the default `cwd` resolve against the directory given to
 * `sandbox()`. Errors carry node's errno `code` ("ENOENT", "EISDIR", ...) on
 * both implementations.
 */

export type EntryType = "file" | "directory" | "symlink" | "other"

export interface Entry {
  readonly name: string
  readonly type: EntryType
}

export interface Stat {
  readonly type: EntryType
  readonly size: number
  readonly mtimeMs: number
  readonly mode: number
}

export interface ExecOptions {
  /** Defaults to the sandbox's directory. A relative cwd resolves against it. */
  readonly cwd?: string
  /** Added to the target machine's own environment. */
  readonly env?: Record<string, string>
  /** Closed (EOF) when omitted. */
  readonly stdin?: string | Uint8Array | ReadableStream<Uint8Array>
  /** Aborting sends SIGTERM to the process. */
  readonly signal?: AbortSignal
}

export interface Execution {
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
  /** The exit code; 128 + n for a process killed by signal n. */
  readonly exited: Promise<number>
  readonly kill: (signal?: string) => void
}

export interface RunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export interface Sandbox {
  /** True when the directory is on another machine than this plugin's process. */
  readonly remote: boolean
  /** "local", or the Sandbox's name. */
  readonly host: string
  /** The absolute directory this handle resolves paths against. */
  readonly directory: string
  readonly read: (path: string) => Promise<Uint8Array>
  readonly readText: (path: string) => Promise<string>
  /** Writes the whole file, creating it if needed (parent directories must exist). */
  readonly write: (path: string, data: string | Uint8Array) => Promise<void>
  readonly list: (path?: string) => Promise<Entry[]>
  /** Follows symlinks. Rejects with ENOENT when the path is missing. */
  readonly stat: (path: string) => Promise<Stat>
  /** An argv array runs without a shell; a string runs as `sh -c <string>` on the target machine. */
  readonly exec: (command: string | readonly string[], options?: ExecOptions) => Execution
  /** `exec`, with stdout and stderr collected as text. */
  readonly run: (command: string | readonly string[], options?: ExecOptions) => Promise<RunResult>
}

export declare function sandbox(directory: string): Sandbox
