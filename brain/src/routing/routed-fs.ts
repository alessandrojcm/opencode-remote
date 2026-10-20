import path from "node:path";
import { Effect, FileSystem, Layer, Sink, Stream } from "effect";
import * as PlatformError from "effect/PlatformError";
import { FSUtil } from "@opencode/util/fs-util";
import type { Glob } from "@opencode/util/glob";
import { sameDirectory } from "@opencode/util/path";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import { SandboxRouter } from "./router.ts";

function crossed(method: string, from: string, to: string) {
  return PlatformError.badArgument({
    module: "FileSystem",
    method,
    description: `${method} across the Brain and a Sandbox, or two Sandboxes: ${from} -> ${to}`,
  });
}

/**
 * A FileSystem that sends each call to the Brain's disk or to a Sandbox's file backend by
 * path, read from the current route table on every call.
 */
export const routedFileSystem = Effect.gen(function* () {
  const local = yield* FileSystem.FileSystem;
  const router = yield* SandboxRouter;
  const backend = yield* SandboxFileBackend;

  const side = (file: string | undefined) =>
    router
      .sandboxFor(file)
      .pipe(Effect.map((sandbox): FileSystem.FileSystem => (sandbox ? backend(sandbox) : local)));

  const on = <A, E, R>(
    file: string | undefined,
    call: (fs: FileSystem.FileSystem) => Effect.Effect<A, E, R>,
  ) => Effect.flatMap(side(file), call);

  const same = (from: string, to: string) =>
    Effect.all([router.sandboxFor(from), router.sandboxFor(to)]).pipe(
      Effect.map(([a, b]) => a === b),
    );

  /** A two-path call that only works when both paths are on one side. */
  const paired = <A, R>(
    method: string,
    from: string,
    to: string,
    call: (fs: FileSystem.FileSystem) => Effect.Effect<A, PlatformError.PlatformError, R>,
  ) =>
    Effect.flatMap(same(from, to), (together) =>
      together ? on(from, call) : Effect.fail(crossed(method, from, to)),
    );

  const routed: FileSystem.FileSystem = {
    ...local,
    access: (file, options) => on(file, (fs) => fs.access(file, options)),
    copy: (from, to, options) => paired("copy", from, to, (fs) => fs.copy(from, to, options)),
    // A single file across sides is a read on one and a write on the other.
    copyFile: (from, to) =>
      Effect.flatMap(same(from, to), (together) =>
        together
          ? on(from, (fs) => fs.copyFile(from, to))
          : on(from, (fs) => fs.readFile(from)).pipe(
              Effect.flatMap((bytes) => on(to, (fs) => fs.writeFile(to, bytes))),
            ),
      ),
    chmod: (file, mode) => on(file, (fs) => fs.chmod(file, mode)),
    chown: (file, uid, gid) => on(file, (fs) => fs.chown(file, uid, gid)),
    exists: (file) => on(file, (fs) => fs.exists(file)),
    glob: (pattern, options) =>
      on(options?.root ?? (path.isAbsolute(pattern) ? pattern : undefined), (fs) =>
        fs.glob(pattern, options),
      ),
    link: (from, to) => paired("link", from, to, (fs) => fs.link(from, to)),
    makeDirectory: (file, options) => on(file, (fs) => fs.makeDirectory(file, options)),
    makeTempDirectory: (options) => on(options?.directory, (fs) => fs.makeTempDirectory(options)),
    makeTempDirectoryScoped: (options) =>
      on(options?.directory, (fs) => fs.makeTempDirectoryScoped(options)),
    makeTempFile: (options) => on(options?.directory, (fs) => fs.makeTempFile(options)),
    makeTempFileScoped: (options) => on(options?.directory, (fs) => fs.makeTempFileScoped(options)),
    open: (file, options) => on(file, (fs) => fs.open(file, options)),
    readDirectory: (file, options) => on(file, (fs) => fs.readDirectory(file, options)),
    readFile: (file) => on(file, (fs) => fs.readFile(file)),
    readFileString: (file, encoding) => on(file, (fs) => fs.readFileString(file, encoding)),
    readLink: (file) => on(file, (fs) => fs.readLink(file)),
    realPath: (file) => on(file, (fs) => fs.realPath(file)),
    remove: (file, options) => on(file, (fs) => fs.remove(file, options)),
    rename: (from, to) => paired("rename", from, to, (fs) => fs.rename(from, to)),
    sink: (file, options) => Sink.unwrap(Effect.map(side(file), (fs) => fs.sink(file, options))),
    stat: (file) => on(file, (fs) => fs.stat(file)),
    stream: (file, options) =>
      Stream.unwrap(Effect.map(side(file), (fs) => fs.stream(file, options))),
    symlink: (target, file) => on(file, (fs) => fs.symlink(target, file)),
    truncate: (file, length) => on(file, (fs) => fs.truncate(file, length)),
    utimes: (file, atime, mtime) => on(file, (fs) => fs.utimes(file, atime, mtime)),
    // Sandbox watches go through the Watcher seam, not FileSystem.watch.
    watch: (file, options) =>
      Stream.unwrap(
        Effect.map(router.sandboxFor(file), (sandbox) =>
          sandbox ? Stream.empty : local.watch(file, options),
        ),
      ),
    writeFile: (file, data, options) => on(file, (fs) => fs.writeFile(file, data, options)),
    writeFileString: (file, data, options) =>
      on(file, (fs) => fs.writeFileString(file, data, options)),
  };

  return routed;
});

function globOptions(options: Glob.Options = {}) {
  return {
    cwd: options.cwd,
    absolute: options.absolute,
    dot: options.dot,
    follow: options.symlink ?? false,
    nodir: options.include !== "all",
  };
}

/**
 * FSUtil on the routed FileSystem. `FSUtil.layer` is reused as is; only the three methods that
 * bypass its injected FileSystem (readDirectoryEntries, scan, globUp) are replaced.
 */
export const routedFSUtilLayer: Layer.Layer<
  FSUtil.Service,
  never,
  SandboxRouter | SandboxFileBackend | FileSystem.FileSystem
> = Layer.effect(
  FSUtil.Service,
  Effect.gen(function* () {
    const base = yield* FSUtil.Service;
    const router = yield* SandboxRouter;
    const backend = yield* SandboxFileBackend;

    const remoteFor = (file: string | undefined) =>
      router
        .sandboxFor(file)
        .pipe(Effect.map((sandbox) => (sandbox ? backend(sandbox) : undefined)));

    const readDirectoryEntries = (directory: string) =>
      Effect.flatMap(remoteFor(directory), (remote) =>
        remote
          ? remote.readDirectoryEntries(directory).pipe(
              Effect.map((entries) => [...entries]),
              Effect.mapError(
                (cause) => new FSUtil.FileSystemError({ method: "readDirectoryEntries", cause }),
              ),
            )
          : base.readDirectoryEntries(directory),
      );

    const scan = (pattern: string, options?: Glob.Options) =>
      Effect.flatMap(
        remoteFor(options?.cwd ?? (path.isAbsolute(pattern) ? pattern : undefined)),
        (remote) =>
          remote
            ? remote.scan(pattern, globOptions(options)).pipe(
                Effect.map((found) => [...found]),
                Effect.mapError((cause) => new FSUtil.FileSystemError({ method: "glob", cause })),
              )
            : base.scan(pattern, options),
      );

    // The same upward walk as FSUtil.globUp, through the routed scan.
    const globUp = Effect.fn("FileSystem.globUp")(function* (
      pattern: string,
      start: string,
      stop?: string,
    ) {
      const result: string[] = [];
      let current = start;

      while (true) {
        const matches = yield* scan(pattern, {
          cwd: current,
          absolute: true,
          include: "file",
          dot: true,
        }).pipe(Effect.orElseSucceed((): string[] => []));

        result.push(...matches);

        if (stop && sameDirectory(stop, current)) break;

        const parent = path.dirname(current);

        if (parent === current) break;

        current = parent;
      }

      return result;
    });

    return FSUtil.Service.of({ ...base, readDirectoryEntries, scan, globUp });
  }),
).pipe(
  Layer.provide(FSUtil.layer),
  Layer.provide(Layer.effect(FileSystem.FileSystem, routedFileSystem)),
);

/** Replaces `FSUtil.node` with FSUtil on the routed FileSystem. */
export const routedFSUtilReplacement = Effect.gen(function* () {
  const context = yield* Effect.context<
    SandboxRouter | SandboxFileBackend | FileSystem.FileSystem
  >();

  return FSUtil.node.replace(routedFSUtilLayer.pipe(Layer.provide(Layer.succeedContext(context))));
});
