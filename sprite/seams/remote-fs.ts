/**
 * THROWAWAY SPIKE (ticket 22): an effect FileSystem whose every call is one
 * request to a Sandbox's fs agent. Errors come back as errno codes and are
 * mapped to the same PlatformError reasons @effect/platform-node uses, so
 * FSUtil's NotFound/PermissionDenied handling works unchanged.
 */
import { ByteSize, Effect, FileSystem, Option, Stream } from "effect"
import * as PlatformError from "effect/PlatformError"
import { AgentCallError, type AgentClient } from "./agent-client"
import type { Stats } from "./stats"

const reason = (code: string): PlatformError.SystemErrorTag => {
  switch (code) {
    case "ENOENT":
      return "NotFound"
    case "EACCES":
      return "PermissionDenied"
    case "EEXIST":
      return "AlreadyExists"
    case "EISDIR":
    case "ENOTDIR":
    case "ELOOP":
      return "BadResource"
    case "EBUSY":
      return "Busy"
    default:
      return "Unknown"
  }
}

export const toPlatformError = (method: string, file: string | undefined, cause: unknown) => {
  if (cause instanceof AgentCallError) {
    // Keep `code` on the cause: core's FileSystem checks `cause.code === "EPERM"`.
    const error = Object.assign(new Error(cause.message), { code: cause.code, syscall: cause.syscall, path: cause.path })
    return PlatformError.systemError({
      _tag: reason(cause.code),
      module: "FileSystem",
      method,
      pathOrDescriptor: file,
      syscall: cause.syscall,
      cause: error,
    })
  }
  return PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method, pathOrDescriptor: file, cause })
}

interface RemoteInfo {
  type: FileSystem.File.Type
  mtimeMs: number
  atimeMs: number
  birthtimeMs: number
  dev: number
  rdev: number
  ino: number
  mode: number
  nlink: number
  uid: number
  gid: number
  size: number
  blksize: number
  blocks: number
}

const toInfo = (info: RemoteInfo): FileSystem.File.Info => ({
  type: info.type,
  mtime: Option.some(new Date(info.mtimeMs)),
  atime: Option.some(new Date(info.atimeMs)),
  birthtime: Option.some(new Date(info.birthtimeMs)),
  dev: info.dev,
  rdev: Option.some(info.rdev),
  ino: Option.some(info.ino),
  mode: info.mode,
  nlink: Option.some(info.nlink),
  uid: Option.some(info.uid),
  gid: Option.some(info.gid),
  size: ByteSize.bytes(BigInt(info.size)),
  blksize: Option.some(ByteSize.bytes(BigInt(info.blksize))),
  blocks: Option.some(info.blocks),
})

const unsupported = (method: string, file: string) =>
  PlatformError.badArgument({ module: "FileSystem", method, description: `${method} is not supported on a Sandbox path: ${file}` })

export interface RemoteFileSystem extends FileSystem.FileSystem {
  /** Typed entries (FSUtil.readDirectoryEntries bypasses FileSystem for these). */
  readonly readDirectoryEntries: (file: string) => Effect.Effect<Array<{ name: string; type: "file" | "directory" | "symlink" | "other" }>, PlatformError.PlatformError>
  /** The `glob` package call FSUtil.scan makes, run on the Sandbox. */
  readonly scan: (pattern: string, options: Record<string, unknown>) => Effect.Effect<string[], PlatformError.PlatformError>
  readonly lstat: (file: string) => Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError>
}

export function makeRemoteFileSystem(client: AgentClient, stats?: Stats, seam: "fsutil" | "environment" = "fsutil"): RemoteFileSystem {
  const call = <A>(method: string, file: string | undefined, op: string, args: ReadonlyArray<unknown>) =>
    Effect.tryPromise({
      try: async () => {
        const started = performance.now()
        try {
          const value = (await client.call(op, args)) as A
          stats?.record(seam, method, performance.now() - started, { detail: file })
          return value
        } catch (error) {
          stats?.record(seam, method, performance.now() - started, {
            detail: file,
            error: error instanceof AgentCallError ? error.code : String(error),
          })
          throw error
        }
      },
      catch: (cause) => toPlatformError(method, file, cause),
    })

  const readRange = (file: string, offset?: number, length?: number) =>
    call<string>("readFile", file, "readFile", offset === undefined && length === undefined ? [file] : [file, { offset: offset ?? 0, length }]).pipe(
      Effect.map((base64) => new Uint8Array(Buffer.from(base64, "base64"))),
    )

  const base = FileSystem.make({
    access: (file, options) => call("access", file, "access", [file, options ?? {}]).pipe(Effect.asVoid),
    copy: (from, to, options) => call("copy", from, "copy", [from, to, options ?? {}]).pipe(Effect.asVoid),
    copyFile: (from, to) => call("copyFile", from, "copyFile", [from, to]).pipe(Effect.asVoid),
    chmod: (file, mode) => call("chmod", file, "chmod", [file, mode]).pipe(Effect.asVoid),
    chown: (file, uid, gid) => call("chown", file, "chown", [file, uid, gid]).pipe(Effect.asVoid),
    glob: (pattern, options) => call<string[]>("glob", options?.root, "glob", [pattern, { root: options?.root, exclude: options?.exclude }]),
    link: (from, to) => call("link", from, "link", [from, to]).pipe(Effect.asVoid),
    makeDirectory: (file, options) => call("makeDirectory", file, "makeDirectory", [file, options ?? {}]).pipe(Effect.asVoid),
    makeTempDirectory: (options) => call<string>("makeTempDirectory", options?.directory, "makeTempDirectory", [options ?? {}]),
    makeTempDirectoryScoped: (options) =>
      Effect.acquireRelease(call<string>("makeTempDirectoryScoped", options?.directory, "makeTempDirectory", [options ?? {}]), (directory) =>
        call("remove", directory, "remove", [directory, { recursive: true }]).pipe(Effect.orDie),
      ),
    makeTempFile: (options) => call<string>("makeTempFile", options?.directory, "makeTempFile", [options ?? {}]),
    makeTempFileScoped: (options) =>
      Effect.acquireRelease(call<string>("makeTempFileScoped", options?.directory, "makeTempFile", [options ?? {}]), (file) =>
        call("remove", file, "remove", [file.slice(0, file.lastIndexOf("/")), { recursive: true }]).pipe(Effect.orDie),
      ),
    open: (file) => Effect.fail(unsupported("open", file)),
    readDirectory: (file, options) => call<string[]>("readDirectory", file, "readDirectory", [file, options ?? {}]),
    readFile: (file) => readRange(file),
    readLink: (file) => call<string>("readLink", file, "readLink", [file]),
    realPath: (file) => call<string>("realPath", file, "realPath", [file]),
    remove: (file, options) => call("remove", file, "remove", [file, options ?? {}]).pipe(Effect.asVoid),
    rename: (from, to) => call("rename", from, "rename", [from, to]).pipe(Effect.asVoid),
    stat: (file) => call<RemoteInfo>("stat", file, "stat", [file]).pipe(Effect.map(toInfo)),
    symlink: (target, file) => call("symlink", file, "symlink", [target, file]).pipe(Effect.asVoid),
    truncate: (file, length) => call("truncate", file, "truncate", [file, length === undefined ? undefined : Number(length)]).pipe(Effect.asVoid),
    utimes: (file, atime, mtime) =>
      call("utimes", file, "utimes", [file, typeof atime === "number" ? atime : atime.getTime(), typeof mtime === "number" ? mtime : mtime.getTime()]).pipe(
        Effect.asVoid,
      ),
    watch: (file) => Stream.fail(unsupported("watch", file)),
    writeFile: (file, data, options) =>
      call("writeFile", file, "writeFile", [file, Buffer.from(data).toString("base64"), { flag: options?.flag, mode: options?.mode }]).pipe(Effect.asVoid),
  })

  return {
    ...base,
    // One request for the requested range instead of open/seek/readAlloc.
    stream: (file, options) =>
      Stream.unwrap(
        readRange(
          file,
          options?.offset === undefined ? undefined : Number(ByteSize.fromInputUnsafe(options.offset)),
          options?.bytesToRead === undefined ? undefined : Number(ByteSize.fromInputUnsafe(options.bytesToRead)),
        ).pipe(Effect.map((bytes) => Stream.make(bytes))),
      ),
    sink: (file) => {
      throw unsupported("sink", file)
    },
    readDirectoryEntries: (file) => call("readDirectoryEntries", file, "readDirectoryEntries", [file]),
    scan: (pattern, options) => call<string[]>("scan", options.cwd as string | undefined, "scan", [pattern, options]),
    lstat: (file) => call<RemoteInfo>("lstat", file, "lstat", [file]).pipe(Effect.map(toInfo)),
  }
}
