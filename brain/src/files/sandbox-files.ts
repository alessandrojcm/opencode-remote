import { Context, Option, Schema, type Effect, type FileSystem, type Stream } from "effect";
import type * as PlatformError from "effect/PlatformError";

export type EntryType = "file" | "directory" | "symlink" | "other";

export interface DirectoryEntry {
  readonly name: string;
  readonly type: EntryType;
}

/** The `glob` options OpenCode's FSUtil.scan uses; results must match `glob@13.0.5`. */
export interface ScanOptions {
  readonly cwd?: string | undefined;
  readonly absolute?: boolean | undefined;
  readonly dot?: boolean | undefined;
  readonly follow?: boolean | undefined;
  readonly nodir?: boolean | undefined;
}

/** What OpenCode's native watcher subscribes to: one file, named entries, or a whole tree. */
export interface WatchTarget {
  readonly target: string;
  readonly type: "file" | "entries" | "directory";
  readonly names?: readonly string[] | undefined;
  readonly ignore?: readonly string[] | undefined;
}

export interface WatchChange {
  readonly path: string;
  readonly type: "create" | "update" | "delete";
}

/**
 * Every file operation the Brain performs on a Sandbox. A file backend implements this for
 * one Sandbox; how it reaches the Sandbox (an agent over ssh, a provider API, the local disk)
 * is the backend's own business.
 *
 * - Paths are absolute paths on the Sandbox.
 * - Nothing may be cached: each call reflects the Sandbox's current state, because shell
 *   commands edit the same files behind the Brain's back.
 * - Failures are `PlatformError`s shaped as `@effect/platform-node` raises them (reason tag
 *   from errno), with node's `code`, `syscall` and `path` kept on `cause`; OpenCode's file
 *   helpers read `cause.code` directly.
 * - `FileSystem.watch` and `open` may fail with `BadArgument`; the Brain watches through
 *   `watchTarget` and never opens file handles on a Sandbox.
 */
export interface SandboxFiles extends FileSystem.FileSystem {
  /** `stat` without following a final symlink. */
  readonly lstat: (
    path: string,
  ) => Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError>;
  readonly readDirectoryEntries: (
    path: string,
  ) => Effect.Effect<readonly DirectoryEntry[], PlatformError.PlatformError>;
  readonly scan: (
    pattern: string,
    options: ScanOptions,
  ) => Effect.Effect<readonly string[], PlatformError.PlatformError>;
  /**
   * Changes under a target, with OpenCode's native watcher semantics: a `file` target reports
   * only that file, `entries` only the named children, `directory` the whole tree minus
   * `ignore`. The stream keeps running across backend reconnects until it is interrupted.
   */
  readonly watchTarget: (
    target: WatchTarget,
  ) => Stream.Stream<WatchChange, PlatformError.PlatformError>;
}

/** The file backend: each Sandbox's `SandboxFiles`, created on first use and reused. */
export class SandboxFileBackend extends Context.Service<
  SandboxFileBackend,
  (sandbox: string) => SandboxFiles
>()("@remote-opencode/SandboxFileBackend") {}

const Errno = Schema.Struct({
  code: Schema.optional(Schema.String),
  syscall: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
});

export type Errno = typeof Errno.Type;

/** node's errno fields from a `SandboxFiles` failure (see the error contract above). */
export function errnoOf(error: PlatformError.PlatformError): Errno {
  return Schema.decodeUnknownOption(Errno)(error.reason.cause).pipe(Option.getOrElse(() => ({})));
}
