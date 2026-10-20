// effect-boundary: Effect's FileSystem has no lstat and no typed directory entries (readdir withFileTypes)
import fs from "node:fs";
import path from "node:path";
import { ByteSize, Context, Effect, FileSystem, Layer, Option, Stream } from "effect";
import * as PlatformError from "effect/PlatformError";
import { glob } from "glob";
import {
  SandboxFileBackend,
  type DirectoryEntry,
  type SandboxFiles,
  type WatchChange,
  type WatchTarget,
} from "./sandbox-files.ts";

const reasons = new Map<string, PlatformError.SystemErrorTag>([
  ["ENOENT", "NotFound"],
  ["EACCES", "PermissionDenied"],
  ["EEXIST", "AlreadyExists"],
  ["EISDIR", "BadResource"],
  ["ENOTDIR", "BadResource"],
  ["EBUSY", "Busy"],
  ["ELOOP", "BadResource"],
]);

const unknownReason: PlatformError.SystemErrorTag = "Unknown";

interface ErrnoFields {
  readonly code?: string | undefined;
  readonly syscall?: string | undefined;
}

/** A node errno failure exactly as `@effect/platform-node`'s FileSystem reports it. */
export function fromNodeError(
  method: string,
  file: string | undefined,
  error: Error & ErrnoFields,
) {
  return PlatformError.systemError({
    _tag: reasons.get(error.code ?? "") ?? unknownReason,
    module: "FileSystem",
    method,
    pathOrDescriptor: file,
    syscall: error.syscall,
    cause: error,
  });
}

function attempt<A>(method: string, file: string | undefined, run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      fromNodeError(method, file, cause instanceof Error ? cause : new Error(String(cause))),
  });
}

function fileType(stats: fs.Stats): FileSystem.File.Type {
  if (stats.isFile()) return "File";

  if (stats.isDirectory()) return "Directory";

  if (stats.isSymbolicLink()) return "SymbolicLink";

  if (stats.isBlockDevice()) return "BlockDevice";

  if (stats.isCharacterDevice()) return "CharacterDevice";

  if (stats.isFIFO()) return "FIFO";

  return stats.isSocket() ? "Socket" : "Unknown";
}

/** node's Stats as FileSystem's Info, field for field as NodeFileSystem.stat builds it. */
function fileInfo(stats: fs.Stats): FileSystem.File.Info {
  return {
    type: fileType(stats),
    mtime: Option.some(stats.mtime),
    atime: Option.some(stats.atime),
    birthtime: Option.some(stats.birthtime),
    dev: stats.dev,
    rdev: Option.some(stats.rdev),
    ino: Option.some(stats.ino),
    mode: stats.mode,
    nlink: Option.some(stats.nlink),
    uid: Option.some(stats.uid),
    gid: Option.some(stats.gid),
    size: ByteSize.bytes(BigInt(stats.size)),
    blksize: Option.some(ByteSize.bytes(BigInt(stats.blksize))),
    blocks: Option.some(stats.blocks),
  };
}

function entryType(entry: fs.Dirent): DirectoryEntry["type"] {
  if (entry.isDirectory()) return "directory";

  if (entry.isSymbolicLink()) return "symlink";

  return entry.isFile() ? "file" : "other";
}

const changeTypes: Record<FileSystem.WatchEvent["_tag"], WatchChange["type"]> = {
  Create: "create",
  Update: "update",
  Remove: "delete",
};

/** The `SandboxFiles` of the machine this process runs on. */
export class LocalFiles extends Context.Service<LocalFiles, SandboxFiles>()(
  "@remote-opencode/LocalFiles",
) {
  /** This machine's disk: what the fs agent serves, and a local test backend. */
  static readonly layer = Layer.effect(
    LocalFiles,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;

      /** FileSystem.watch with OpenCode's native watcher targets and event names. */
      const watchTarget = (
        target: WatchTarget,
      ): Stream.Stream<WatchChange, PlatformError.PlatformError> => {
        const directory = target.type === "file" ? path.dirname(target.target) : target.target;

        let wanted: ReadonlySet<string> | undefined;

        if (target.type === "file") wanted = new Set([path.basename(target.target)]);

        if (target.type === "entries") wanted = new Set(target.names);

        const ignored = (target.ignore ?? []).map((entry) => path.resolve(target.target, entry));

        return fileSystem.watch(directory, { recursive: target.type === "directory" }).pipe(
          Stream.filter((event) => !wanted || wanted.has(event.path)),
          Stream.map((event): WatchChange => ({
            path: path.join(directory, event.path),
            type: changeTypes[event._tag],
          })),
          Stream.filter(
            (change) =>
              !ignored.some(
                (entry) => change.path === entry || change.path.startsWith(`${entry}/`),
              ),
          ),
        );
      };

      return LocalFiles.of({
        ...fileSystem,
        lstat: (file) =>
          attempt("lstat", file, () => fs.promises.lstat(file)).pipe(Effect.map(fileInfo)),
        readDirectoryEntries: (directory) =>
          attempt("readDirectoryEntries", directory, () =>
            fs.promises.readdir(directory, { withFileTypes: true }),
          ).pipe(
            Effect.map((entries) =>
              entries.map((entry) => ({ name: entry.name, type: entryType(entry) })),
            ),
          ),
        scan: (pattern, options) => attempt("scan", options.cwd, () => glob(pattern, options)),
        watchTarget,
      });
    }),
  );
}

/** A file backend whose every Sandbox is this machine's disk (tests and shared-disk fixtures). */
export const LocalFileBackend: Layer.Layer<SandboxFileBackend, never, FileSystem.FileSystem> =
  Layer.effect(
    SandboxFileBackend,
    Effect.gen(function* () {
      const files = yield* LocalFiles;

      return () => files;
    }),
  ).pipe(Layer.provide(LocalFiles.layer));
