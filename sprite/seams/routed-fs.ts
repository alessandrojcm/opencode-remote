/**
 * THROWAWAY SPIKE (ticket 22): the FSUtil seam. A FileSystem that sends each
 * call to the Brain's disk or to a Sandbox's fs agent by path, and an FSUtil
 * built on it. FSUtil.layer is reused as is; only the three methods that bypass
 * its injected FileSystem (readDirectoryEntries, scan, globUp) are replaced.
 */
import path from "node:path"
import { Effect, FileSystem, Layer, Stream } from "effect"
import * as PlatformError from "effect/PlatformError"
import { FSUtil } from "@opencode/util/fs-util"
import { sameDirectory } from "@opencode/util/path"
import type { Glob } from "@opencode/util/glob"
import type { RemoteFileSystem } from "./remote-fs"
import type { Router } from "./route"
import type { Stats } from "./stats"

export interface Sides {
  readonly local: FileSystem.FileSystem
  readonly router: Router
  readonly remote: (sandbox: string) => RemoteFileSystem
  readonly stats?: Stats
}

const crossed = (method: string, from: string, to: string) =>
  PlatformError.badArgument({ module: "FileSystem", method, description: `${method} across the Brain and a Sandbox: ${from} -> ${to}` })

export function makeRoutedFileSystem(sides: Sides): FileSystem.FileSystem {
  const { local, router, remote, stats } = sides
  const side = (file: string | undefined): FileSystem.FileSystem => {
    const sandbox = router.sandboxFor(file)
    return sandbox ? remote(sandbox) : local
  }
  const pair = (method: string, from: string, to: string) => {
    const a = router.sandboxFor(from)
    const b = router.sandboxFor(to)
    if (a === b) return { same: side(from) }
    stats?.record("leak", `${method}:cross`, 0, { detail: `${from} -> ${to}` })
    return { from: side(from), to: side(to) }
  }
  // A file copy between the Brain and a Sandbox is a read on one side and a write on the other.
  const crossCopy = (from: FileSystem.FileSystem, to: FileSystem.FileSystem, a: string, b: string) =>
    from.readFile(a).pipe(Effect.flatMap((bytes) => to.writeFile(b, bytes)))

  return {
    ...local,
    access: (file, options) => side(file).access(file, options),
    copy: (from, to, options) => {
      const route = pair("copy", from, to)
      // A recursive copy (with overwrite/timestamp options) across the boundary isn't worth emulating here.
      return route.same ? route.same.copy(from, to, options) : Effect.fail(crossed("copy", from, to))
    },
    copyFile: (from, to) => {
      const route = pair("copyFile", from, to)
      return route.same ? route.same.copyFile(from, to) : crossCopy(route.from, route.to, from, to)
    },
    chmod: (file, mode) => side(file).chmod(file, mode),
    chown: (file, uid, gid) => side(file).chown(file, uid, gid),
    exists: (file) => side(file).exists(file),
    glob: (pattern, options) => side(options?.root ?? (path.isAbsolute(pattern) ? pattern : undefined)).glob(pattern, options),
    link: (from, to) => {
      const route = pair("link", from, to)
      return route.same ? route.same.link(from, to) : Effect.fail(crossed("link", from, to))
    },
    makeDirectory: (file, options) => side(file).makeDirectory(file, options),
    makeTempDirectory: (options) => side(options?.directory).makeTempDirectory(options),
    makeTempDirectoryScoped: (options) => side(options?.directory).makeTempDirectoryScoped(options),
    makeTempFile: (options) => side(options?.directory).makeTempFile(options),
    makeTempFileScoped: (options) => side(options?.directory).makeTempFileScoped(options),
    open: (file, options) => side(file).open(file, options),
    readDirectory: (file, options) => side(file).readDirectory(file, options),
    readFile: (file) => side(file).readFile(file),
    readFileString: (file, encoding) => side(file).readFileString(file, encoding),
    readLink: (file) => side(file).readLink(file),
    realPath: (file) => side(file).realPath(file),
    remove: (file, options) => side(file).remove(file, options),
    rename: (from, to) => {
      const route = pair("rename", from, to)
      return route.same ? route.same.rename(from, to) : Effect.fail(crossed("rename", from, to))
    },
    sink: (file, options) => side(file).sink(file, options),
    stat: (file) => side(file).stat(file),
    stream: (file, options) => side(file).stream(file, options),
    symlink: (target, file) => side(file).symlink(target, file),
    truncate: (file, length) => side(file).truncate(file, length),
    utimes: (file, atime, mtime) => side(file).utimes(file, atime, mtime),
    watch: (file, options) => (router.sandboxFor(file) ? Stream.empty : local.watch(file, options)),
    writeFile: (file, data, options) => side(file).writeFile(file, data, options),
    writeFileString: (file, data, options) => side(file).writeFileString(file, data, options),
  }
}

const globOptions = (options: Glob.Options = {}) => ({
  cwd: options.cwd,
  absolute: options.absolute,
  dot: options.dot,
  follow: options.symlink ?? false,
  nodir: options.include !== "all",
})

/** A closed FSUtil layer for `FSUtil.node.replace(...)`. */
export function routedFSUtilLayer(sides: Sides): Layer.Layer<FSUtil.Service> {
  const routed = makeRoutedFileSystem(sides)
  const remoteFor = (file: string | undefined) => {
    const sandbox = sides.router.sandboxFor(file)
    return sandbox ? sides.remote(sandbox) : undefined
  }

  return Layer.effect(
    FSUtil.Service,
    Effect.gen(function* () {
      const base = yield* FSUtil.Service

      const readDirectoryEntries = (directory: string) => {
        const remote = remoteFor(directory)
        if (!remote) return base.readDirectoryEntries(directory)
        return remote
          .readDirectoryEntries(directory)
          .pipe(Effect.mapError((cause) => new FSUtil.FileSystemError({ method: "readDirectoryEntries", cause })))
      }

      const scan = (pattern: string, options?: Glob.Options) => {
        const remote = remoteFor(options?.cwd ?? (path.isAbsolute(pattern) ? pattern : undefined))
        if (!remote) return base.scan(pattern, options)
        return remote.scan(pattern, globOptions(options)).pipe(Effect.mapError((cause) => new FSUtil.FileSystemError({ method: "glob", cause })))
      }

      // Same walk as FSUtil.globUp, but through the routed scan above.
      const globUp = Effect.fn("FileSystem.globUp")(function* (pattern: string, start: string, stop?: string) {
        const result: string[] = []
        let current = start
        while (true) {
          const matches = yield* scan(pattern, { cwd: current, absolute: true, include: "file", dot: true }).pipe(
            Effect.orElseSucceed(() => [] as string[]),
          )
          result.push(...matches)
          if (stop && sameDirectory(stop, current)) break
          const parent = path.dirname(current)
          if (parent === current) break
          current = parent
        }
        return result
      })

      return FSUtil.Service.of({ ...base, readDirectoryEntries, scan, globUp })
    }),
  ).pipe(Layer.provide(FSUtil.layer), Layer.provide(Layer.succeed(FileSystem.FileSystem, routed)))
}
