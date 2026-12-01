import path from "node:path";
import { Effect, FileSystem, Layer, Option, Stream } from "effect";
import type * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import {
  Environment,
  Failed,
  makeFiles,
  makeLocalDriver,
  NotFound,
  WrongKind,
  type FileInfo,
  type Files,
  type FilesImpl,
  type FileType,
} from "@opencode/core/environment/index";
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner";
import { makeLocationNode } from "@opencode/util/effect/app-node";
import { errnoOf, SandboxFileBackend, type SandboxFiles } from "../files/sandbox-files.ts";
import { SandboxRouter } from "./router.ts";

const fileTypes = new Map<FileSystem.File.Type, FileType>([
  ["File", "file"],
  ["Directory", "directory"],
  ["SymbolicLink", "symlink"],
]);

function fileInfo(info: FileSystem.File.Info): FileInfo {
  return {
    type: fileTypes.get(info.type) ?? "other",
    size: Number(info.size),
    mtimeMs: Option.getOrElse(
      Option.map(info.mtime, (date) => date.getTime()),
      () => 0,
    ),
  };
}

/** What the local driver treats as missing: ENOENT, or a path through a non-directory. */
function missing(error: PlatformError.PlatformError) {
  const code = errnoOf(error).code;

  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * OpenCode's local Environment driver semantics (lstat for `stat`, followed reads and lists,
 * parent-creating writes, forced recursive removal, move into a directory) on a Sandbox's
 * `SandboxFiles` instead of the Brain's node:fs.
 */
export function sandboxDriverFiles(files: SandboxFiles): FilesImpl {
  const failed = (file: string) => (cause: PlatformError.PlatformError) =>
    new Failed({ path: file, cause });

  const lookup = (file: string) => (cause: PlatformError.PlatformError) =>
    missing(cause) ? new NotFound({ path: file }) : new Failed({ path: file, cause });

  const stat = (file: string, follow: boolean) =>
    (follow ? files.stat(file) : files.lstat(file)).pipe(
      Effect.map(fileInfo),
      Effect.mapError(lookup(file)),
    );

  return {
    read: (file, range) =>
      Effect.gen(function* () {
        const info = yield* stat(file, true);

        if (info.type !== "file") return yield* new WrongKind({ path: file, actual: info.type });

        const bytes = yield* (
          range
            ? Stream.runCollect(
                files.stream(file, {
                  offset: range.offset,
                  bytesToRead: range.length,
                }),
              ).pipe(Effect.map((chunks) => new Uint8Array(Buffer.concat([...chunks]))))
            : files.readFile(file)
        ).pipe(Effect.mapError(lookup(file)));

        return { info, bytes };
      }),
    stat: (file) => stat(file, false),
    list: (file) =>
      Effect.gen(function* () {
        const info = yield* stat(file, true);

        if (info.type !== "directory")
          return yield* new WrongKind({ path: file, actual: info.type });

        const entries = yield* files.readDirectoryEntries(file).pipe(Effect.mapError(lookup(file)));

        return entries.map((entry) => ({
          name: entry.name,
          type: fileTypes.get(entry.type) ?? "other",
        }));
      }),
    write: (file, bytes) =>
      files
        .makeDirectory(path.dirname(file), { recursive: true })
        .pipe(Effect.andThen(files.writeFile(file, bytes)), Effect.mapError(failed(file))),
    // Like the local driver's appendFile: creates the file, not its directory.
    append: (file, bytes) =>
      files.writeFile(file, bytes, { flag: "a" }).pipe(Effect.mapError(failed(file))),
    remove: (file) =>
      files.remove(file, { recursive: true, force: true }).pipe(Effect.mapError(failed(file))),
    move: (from, to) =>
      Effect.gen(function* () {
        yield* stat(from, false);

        const destination = yield* stat(to, false).pipe(
          Effect.map((info) =>
            info.type === "directory" ? path.join(to, path.basename(from)) : to,
          ),
          Effect.catchTag("Environment.NotFound", () => Effect.succeed(to)),
        );

        yield* files.rename(from, destination).pipe(Effect.mapError(failed(from)));
      }),
    mkdir: (file) =>
      files.makeDirectory(file, { recursive: true }).pipe(Effect.mapError(failed(file))),
  };
}

/**
 * `Environment.node` with routed files. Every Location stays local; tool file operations go
 * where each path lives (moves never cross the Brain/Sandbox boundary), and the Environment's
 * spawner is the routed one (`CrossSpawnSpawner.node` is replaced too), so `shell`, `rg` and
 * stdio MCP servers follow their cwd.
 */
export const routedEnvironmentLayer: Layer.Layer<
  Environment.Service,
  never,
  ChildProcessSpawner | SandboxRouter | SandboxFileBackend
> = Layer.effect(
  Environment.Service,
  Effect.gen(function* () {
    const router = yield* SandboxRouter;
    const backend = yield* SandboxFileBackend;
    const spawner = yield* ChildProcessSpawner;

    // effect-boundary: OpenCode's makeLocalDriver(spawner) takes a spawner
    const local = makeFiles(makeLocalDriver(spawner));

    const side = (file: string) =>
      router
        .sandboxFor(file)
        .pipe(
          Effect.map((sandbox): FilesImpl =>
            sandbox ? sandboxDriverFiles(backend(sandbox)) : local,
          ),
        );

    const files: Files = {
      read: (file, range) => Effect.flatMap(side(file), (on) => on.read(file, range)),
      write: (file, bytes) => Effect.flatMap(side(file), (on) => on.write(file, bytes)),
      stat: (file) => Effect.flatMap(side(file), (on) => on.stat(file)),
      list: (file) => Effect.flatMap(side(file), (on) => on.list(file)),
      remove: (file) => Effect.flatMap(side(file), (on) => on.remove(file)),
      mkdir: (file) => Effect.flatMap(side(file), (on) => on.mkdir(file)),
      append: (file, bytes) => Effect.flatMap(side(file), (on) => on.append(file, bytes)),
      move: (from, to) =>
        Effect.gen(function* () {
          if ((yield* router.sandboxFor(from)) !== (yield* router.sandboxFor(to)))
            return yield* new Failed({
              path: from,
              cause: new Error(`move across the Brain and a Sandbox: ${from} -> ${to}`),
            });

          return yield* (yield* side(from)).move(from, to);
        }),
    };

    // The stock local environment (id, `local: true`, path rules, home, rg) with routed files:
    // the Working copy reads as local, as with the pre-2.4 Environment of `{ files, spawner }`.
    return Environment.Service.of({ ...Environment.local(spawner), files });
  }),
);

/** Replaces `Environment.node`; its spawner comes from the (replaced) `CrossSpawnSpawner.node`. */
export const routedEnvironmentReplacement = Effect.gen(function* () {
  const context = yield* Effect.context<SandboxRouter | SandboxFileBackend>();

  return Environment.node.replace(
    makeLocationNode({
      service: Environment.Service,
      layer: routedEnvironmentLayer.pipe(Layer.provide(Layer.succeedContext(context))),
      deps: [CrossSpawnSpawner.node],
    }),
  );
});
