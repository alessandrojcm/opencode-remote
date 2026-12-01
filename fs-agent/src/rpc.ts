import {
  ByteSize,
  Effect,
  FileSystem,
  Option,
  Result,
  Schedule,
  Schema,
  type Scope,
  Stream,
} from "effect";
import * as PlatformError from "effect/PlatformError";
import { Rpc, RpcClientError, RpcGroup, type RpcClient } from "effect/rpc";
import { LocalFiles } from "./local.ts";
import { errnoOf, type SandboxFiles, type WatchChange } from "./sandbox-files.ts";

const Path = Schema.String;
const OptionalBoolean = Schema.optional(Schema.Boolean);
const OptionalNumber = Schema.optional(Schema.Number);
const OptionalString = Schema.optional(Schema.String);
const Strings = Schema.Array(Schema.String);

const OpenFlag = Schema.Literals(["r", "r+", "w", "wx", "w+", "wx+", "a", "ax", "a+", "ax+"]);

const SystemErrorTags = [
  "AlreadyExists",
  "BadResource",
  "Busy",
  "InvalidData",
  "NotFound",
  "PermissionDenied",
  "TimedOut",
  "UnexpectedEof",
  "Unknown",
  "WouldBlock",
  "WriteZero",
] as const satisfies readonly PlatformError.SystemErrorTag[];

/** A PlatformError on the wire, with the errno fields node put on its cause. */
export class SandboxFileError extends Schema.TaggedError<SandboxFileError>()("SandboxFileError", {
  reason: Schema.Literals([...SystemErrorTags, "BadArgument"]),
  module: Schema.String,
  method: Schema.String,
  path: OptionalString,
  syscall: OptionalString,
  description: OptionalString,
  code: OptionalString,
  message: Schema.String,
}) {}

export function toWireError(error: PlatformError.PlatformError) {
  const reason = error.reason;
  const cause = errnoOf(error);

  if (reason instanceof PlatformError.BadArgument)
    return new SandboxFileError({
      reason: "BadArgument",
      module: reason.module,
      method: reason.method,
      description: reason.description,
      message: reason.message,
    });

  return new SandboxFileError({
    reason: reason._tag,
    module: reason.module,
    method: reason.method,
    path: reason.pathOrDescriptor === undefined ? undefined : String(reason.pathOrDescriptor),
    syscall: reason.syscall ?? cause.syscall,
    description: reason.description,
    code: cause.code,
    message: reason.message,
  });
}

export function fromWireError(error: SandboxFileError) {
  if (error.reason === "BadArgument")
    return PlatformError.badArgument({
      module: error.module,
      method: error.method,
      description: error.description,
    });

  // OpenCode's file helpers read node's `code` from the cause.
  const cause = Object.assign(new Error(error.message), {
    code: error.code,
    syscall: error.syscall,
    path: error.path,
  });

  return PlatformError.systemError({
    _tag: error.reason,
    module: error.module,
    method: error.method,
    pathOrDescriptor: error.path,
    syscall: error.syscall,
    description: error.description,
    cause,
  });
}

const FileType = Schema.Literals([
  "File",
  "Directory",
  "SymbolicLink",
  "BlockDevice",
  "CharacterDevice",
  "FIFO",
  "Socket",
  "Unknown",
]);

const Millis = Schema.NullOr(Schema.Number);

/**
 * FileSystem's Info with Options as nulls and Dates as epoch milliseconds.
 *
 * JSON has no bigint representation, so every integer that Effect models as a bigint is a
 * decimal string on the wire. Do not change these back to numbers: filesystem identifiers and
 * sizes can exceed Number.MAX_SAFE_INTEGER.
 */
export const WireInfo = Schema.Struct({
  type: FileType,
  mtime: Millis,
  atime: Millis,
  birthtime: Millis,
  dev: Schema.BigIntFromString,
  rdev: Schema.NullOr(Schema.BigIntFromString),
  ino: Schema.NullOr(Schema.BigIntFromString),
  mode: Schema.Number,
  nlink: Schema.NullOr(Schema.BigIntFromString),
  uid: Schema.NullOr(Schema.Number),
  gid: Schema.NullOr(Schema.Number),
  size: Schema.BigIntFromString,
  blksize: Schema.NullOr(Schema.BigIntFromString),
  blocks: Schema.NullOr(Schema.BigIntFromString),
});

export function toWireInfo(info: FileSystem.File.Info): typeof WireInfo.Type {
  const date = (value: Option.Option<Date>) =>
    Option.getOrNull(Option.map(value, (d) => d.getTime()));

  return {
    type: info.type,
    mtime: date(info.mtime),
    atime: date(info.atime),
    birthtime: date(info.birthtime),
    dev: info.dev,
    rdev: Option.getOrNull(info.rdev),
    ino: Option.getOrNull(info.ino),
    mode: info.mode,
    nlink: Option.getOrNull(info.nlink),
    uid: Option.getOrNull(info.uid),
    gid: Option.getOrNull(info.gid),
    size: ByteSize.toBigInt(info.size),
    blksize: Option.getOrNull(Option.map(info.blksize, ByteSize.toBigInt)),
    blocks: Option.getOrNull(info.blocks),
  };
}

export function fromWireInfo(info: typeof WireInfo.Type): FileSystem.File.Info {
  const date = (value: number | null) =>
    Option.map(Option.fromNullishOr(value), (ms) => new Date(ms));

  return {
    type: info.type,
    mtime: date(info.mtime),
    atime: date(info.atime),
    birthtime: date(info.birthtime),
    dev: info.dev,
    rdev: Option.fromNullishOr(info.rdev),
    ino: Option.fromNullishOr(info.ino),
    mode: info.mode,
    nlink: Option.fromNullishOr(info.nlink),
    uid: Option.fromNullishOr(info.uid),
    gid: Option.fromNullishOr(info.gid),
    size: ByteSize.bytes(BigInt(info.size)),
    blksize: Option.map(Option.fromNullishOr(info.blksize), (size) => ByteSize.bytes(BigInt(size))),
    blocks: Option.fromNullishOr(info.blocks),
  };
}

const Entry = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals([
    "File",
    "Directory",
    "SymbolicLink",
    "BlockDevice",
    "CharacterDevice",
    "FIFO",
    "Socket",
    "Unknown",
  ]),
});

const Change = Schema.Struct({
  path: Schema.String,
  type: Schema.Literals(["create", "update", "delete"]),
});

const Time = Schema.Union([Schema.Number, Schema.Date]);

const call = <
  const Tag extends string,
  Payload extends Schema.Struct.Fields,
  Success extends Schema.Top = Schema.Void,
>(
  tag: Tag,
  payload: Payload,
  success?: Success,
) => Rpc.make(tag, { payload, success, error: SandboxFileError });

/** Increment when the ndjson RPC contract changes incompatibly. */
export const SANDBOX_FILES_PROTOCOL_VERSION = 3;

/** The wire form of `SandboxFiles`: one request per operation. */
export class SandboxFilesRpcs extends RpcGroup.make(
  call("access", {
    path: Path,
    ok: OptionalBoolean,
    readable: OptionalBoolean,
    writable: OptionalBoolean,
  }),
  call("copy", {
    from: Path,
    to: Path,
    overwrite: OptionalBoolean,
    preserveTimestamps: OptionalBoolean,
  }),
  call("copyFile", { from: Path, to: Path }),
  call("chmod", { path: Path, mode: Schema.Number }),
  call("chown", { path: Path, uid: Schema.Number, gid: Schema.Number }),
  call(
    "glob",
    {
      pattern: Schema.String,
      root: OptionalString,
      exclude: Schema.optional(Strings),
      dot: OptionalBoolean,
    },
    Strings,
  ),
  call("link", { from: Path, to: Path }),
  call("makeDirectory", { path: Path, recursive: OptionalBoolean, mode: OptionalNumber }),
  call("makeTempDirectory", { directory: OptionalString, prefix: OptionalString }, Schema.String),
  call(
    "makeTempFile",
    { directory: OptionalString, prefix: OptionalString, suffix: OptionalString },
    Schema.String,
  ),
  call("readDirectory", { path: Path, recursive: OptionalBoolean }, Strings),
  call(
    "readFile",
    { path: Path, offset: OptionalNumber, length: OptionalNumber },
    Schema.Uint8Array,
  ),
  call("readLink", { path: Path }, Schema.String),
  call("realPath", { path: Path }, Schema.String),
  call("remove", { path: Path, recursive: OptionalBoolean, force: OptionalBoolean }),
  call("rename", { from: Path, to: Path }),
  call("stat", { path: Path }, WireInfo),
  call("lstat", { path: Path }, WireInfo),
  call("symlink", { target: Path, path: Path }),
  call("truncate", { path: Path, length: OptionalNumber }),
  call("utimes", { path: Path, atime: Time, mtime: Time }),
  call("writeFile", {
    path: Path,
    data: Schema.Uint8Array,
    flag: Schema.optional(OpenFlag),
    mode: OptionalNumber,
  }),
  call("readDirectoryEntries", { path: Path }, Schema.Array(Entry)),
  call(
    "scan",
    {
      pattern: Schema.String,
      cwd: OptionalString,
      absolute: OptionalBoolean,
      dot: OptionalBoolean,
      follow: OptionalBoolean,
      nodir: OptionalBoolean,
      ignore: Schema.optional(Strings),
    },
    Strings,
  ),
  Rpc.make("watchTarget", {
    payload: {
      target: Path,
      type: Schema.Literals(["file", "entries", "directory"]),
      names: Schema.optional(Strings),
      ignore: Schema.optional(Strings),
    },
    success: Change,
    error: SandboxFileError,
    stream: true,
  }),
) {}

type Wire<A> = Effect.Effect<A, SandboxFileError>;

function wire<A>(effect: Effect.Effect<A, PlatformError.PlatformError>): Wire<A> {
  return Effect.mapError(effect, toWireError);
}

/** Serves this machine's `LocalFiles` as `SandboxFilesRpcs` (the fs agent's handlers). */
export const SandboxFilesHandlers = SandboxFilesRpcs.toLayer(
  Effect.gen(function* () {
    const files = yield* LocalFiles;

    // A range read is served as the bytes of one `stream` call, joined.
    const readRange = (path: string, offset?: number, length?: number) =>
      offset === undefined && length === undefined
        ? files.readFile(path)
        : Stream.runCollect(files.stream(path, { offset: offset ?? 0, bytesToRead: length })).pipe(
            Effect.map((chunks) => new Uint8Array(Buffer.concat([...chunks]))),
          );

    return {
      access: (p) => wire(files.access(p.path, p)),
      copy: (p) => wire(files.copy(p.from, p.to, p)),
      copyFile: (p) => wire(files.copyFile(p.from, p.to)),
      chmod: (p) => wire(files.chmod(p.path, p.mode)),
      chown: (p) => wire(files.chown(p.path, p.uid, p.gid)),
      glob: (p) => wire(files.glob(p.pattern, p)),
      link: (p) => wire(files.link(p.from, p.to)),
      makeDirectory: (p) => wire(files.makeDirectory(p.path, p)),
      makeTempDirectory: (p) => wire(files.makeTempDirectory(p)),
      makeTempFile: (p) => wire(files.makeTempFile(p)),
      readDirectory: (p) => wire(files.readDirectory(p.path, p)),
      readFile: (p) => wire(readRange(p.path, p.offset, p.length)),
      readLink: (p) => wire(files.readLink(p.path)),
      realPath: (p) => wire(files.realPath(p.path)),
      remove: (p) => wire(files.remove(p.path, p)),
      rename: (p) => wire(files.rename(p.from, p.to)),
      stat: (p) => wire(files.stat(p.path).pipe(Effect.map(toWireInfo))),
      lstat: (p) => wire(files.lstat(p.path).pipe(Effect.map(toWireInfo))),
      symlink: (p) => wire(files.symlink(p.target, p.path)),
      truncate: (p) => wire(files.truncate(p.path, p.length)),
      utimes: (p) => wire(files.utimes(p.path, p.atime, p.mtime)),
      writeFile: (p) => wire(files.writeFile(p.path, p.data, p)),
      readDirectoryEntries: (p) => wire(files.readDirectoryEntries(p.path)),
      scan: (p) => wire(files.scan(p.pattern, p)),
      watchTarget: (p) => files.watchTarget(p).pipe(Stream.mapError(toWireError)),
    };
  }),
);

export type SandboxFilesClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof SandboxFilesRpcs>,
  RpcClientError.RpcClientError
>;

const unknownReason: PlatformError.SystemErrorTag = "Unknown";

function unreachable(
  method: string,
  path: string | undefined,
  error: RpcClientError.RpcClientError,
) {
  return PlatformError.systemError({
    _tag: unknownReason,
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
    description: "the Sandbox file backend is unreachable",
    cause: error,
  });
}

function unsupported(method: string, path: string) {
  return PlatformError.badArgument({
    module: "FileSystem",
    method,
    description: `${method} is not supported on a Sandbox path: ${path}`,
  });
}

/**
 * `SandboxFiles` over a `SandboxFilesRpcs` client. `client` acquires the client for the
 * current scope (e.g. an `RcMap` lease), held for one call or for a watch's lifetime.
 * Transport failures become `Unknown` PlatformErrors on the call that hit them; watches
 * resubscribe after a reconnect.
 */
export function rpcSandboxFiles(
  client: Effect.Effect<SandboxFilesClient, never, Scope.Scope>,
): SandboxFiles {
  const run = <A>(
    method: string,
    path: string | undefined,
    request: (
      client: SandboxFilesClient,
    ) => Effect.Effect<A, SandboxFileError | RpcClientError.RpcClientError>,
  ) =>
    Effect.flatMap(client, request).pipe(
      Effect.scoped,
      Effect.mapError((error) =>
        error instanceof SandboxFileError ? fromWireError(error) : unreachable(method, path, error),
      ),
    );

  const readRangeRemote = (path: string, offset?: number, length?: number) =>
    run("readFile", path, (c) => c.readFile({ path, offset, length }));

  const removeLater = (path: string, recursive: boolean) =>
    run("remove", path, (c) => c.remove({ path, recursive })).pipe(Effect.orDie);

  const base = FileSystem.make({
    access: (path, options) => run("access", path, (c) => c.access({ path, ...options })),
    copy: (from, to, options) => run("copy", from, (c) => c.copy({ from, to, ...options })),
    copyFile: (from, to) => run("copyFile", from, (c) => c.copyFile({ from, to })),
    chmod: (path, mode) => run("chmod", path, (c) => c.chmod({ path, mode })),
    chown: (path, uid, gid) => run("chown", path, (c) => c.chown({ path, uid, gid })),
    link: (from, to) => run("link", from, (c) => c.link({ from, to })),
    makeDirectory: (path, options) =>
      run("makeDirectory", path, (c) => c.makeDirectory({ path, ...options })),
    makeTempDirectory: (options) =>
      run("makeTempDirectory", options?.directory, (c) => c.makeTempDirectory({ ...options })),
    makeTempDirectoryScoped: (options) =>
      Effect.acquireRelease(
        run("makeTempDirectory", options?.directory, (c) => c.makeTempDirectory({ ...options })),
        (directory) => removeLater(directory, true),
      ),
    makeTempFile: (options) =>
      run("makeTempFile", options?.directory, (c) => c.makeTempFile({ ...options })),
    // Like NodeFileSystem: the file sits in its own temporary directory, removed with it.
    makeTempFileScoped: (options) =>
      Effect.acquireRelease(
        run("makeTempFile", options?.directory, (c) => c.makeTempFile({ ...options })),
        (file) => removeLater(file.slice(0, file.lastIndexOf("/")), true),
      ),
    open: (path) => Effect.fail(unsupported("open", path)),
    readDirectory: (path, options) =>
      run("readDirectory", path, (c) => c.readDirectory({ path, ...options })).pipe(
        Effect.map((names) => [...names]),
      ),
    readDirectoryEntries: (path) =>
      run("readDirectoryEntries", path, (c) => c.readDirectoryEntries({ path })),
    readFile: (path) => readRangeRemote(path),
    readLink: (path) => run("readLink", path, (c) => c.readLink({ path })),
    realPath: (path) => run("realPath", path, (c) => c.realPath({ path })),
    remove: (path, options) => run("remove", path, (c) => c.remove({ path, ...options })),
    rename: (from, to) => run("rename", from, (c) => c.rename({ from, to })),
    stat: (path) => run("stat", path, (c) => c.stat({ path })).pipe(Effect.map(fromWireInfo)),
    lstat: (path) => run("lstat", path, (c) => c.lstat({ path })).pipe(Effect.map(fromWireInfo)),
    symlink: (target, path) => run("symlink", path, (c) => c.symlink({ target, path })),
    truncate: (path, length) => run("truncate", path, (c) => c.truncate({ path, length })),
    utimes: (path, atime, mtime) => run("utimes", path, (c) => c.utimes({ path, atime, mtime })),
    watch: (path) => Stream.fail(unsupported("watch", path)),
    writeFile: (path, data, options) =>
      run("writeFile", path, (c) => c.writeFile({ path, data, ...options })),
  });

  return {
    ...base,
    // One request for the whole walk instead of `FileSystem.make`'s per-directory listing.
    glob: (pattern, options) =>
      run("glob", options?.root, (c) =>
        c.glob({ pattern, root: options?.root, exclude: options?.exclude, dot: options?.dot }),
      ).pipe(Effect.map((found) => [...found])),
    // One request for the requested range instead of open/seek/read.
    stream: (path, options) =>
      Stream.unwrap(
        readRangeRemote(
          path,
          options?.offset === undefined
            ? undefined
            : Number(ByteSize.fromInputUnsafe(options.offset)),
          options?.bytesToRead === undefined
            ? undefined
            : Number(ByteSize.fromInputUnsafe(options.bytesToRead)),
        ).pipe(Effect.map((bytes) => Stream.make(bytes))),
      ),
    scan: (pattern, options) => run("scan", options.cwd, (c) => c.scan({ pattern, ...options })),
    watchTarget: (target) =>
      Stream.unwrap(Effect.map(client, (c) => c.watchTarget(target))).pipe(
        // Retry only lost connections (the client reconnects); a Sandbox-side failure ends the watch.
        Stream.map((change): Result.Result<WatchChange, SandboxFileError> =>
          Result.succeed(change),
        ),
        Stream.catchTag("SandboxFileError", (error) => Stream.make(Result.fail(error))),
        Stream.retry(Schedule.spaced("1 second")),
        Stream.mapError((error) => unreachable("watch", target.target, error)),
        Stream.mapEffect((result) =>
          Result.isSuccess(result)
            ? Effect.succeed(result.success)
            : Effect.fail(fromWireError(result.failure)),
        ),
      ),
  };
}
