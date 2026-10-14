/**
 * THROWAWAY SPIKE (ticket 22): the Environment seam. For a local Location,
 * stock OpenCode builds `makeLocalDriver(spawner)`, whose tool file operations
 * (read, write, edit, glob, grep's file reads) are raw node:fs on the Brain.
 * This replacement keeps the Location local and routes each file operation by
 * path: Sandbox paths use OpenCode's own exec-default scripts (`stat`, `cat`,
 * `find`) through the Sandbox spawner, as a Workspace driver without file
 * overrides would (ticket 19); Brain paths keep the stock local driver.
 * The Environment's spawner is the routed process spawner, so `shell`, `rg`
 * and MCP stdio follow their cwd.
 */
import { Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Environment, Failed, execDefaults, makeFiles, makeLocalDriver, type Files, type FilesImpl } from "@opencode/core/environment/index"
import type { Router } from "./route"

export function routedFiles(local: FilesImpl, router: Router, remote: (sandbox: string) => FilesImpl): Files {
  const side = (path: string) => {
    const sandbox = router.sandboxFor(path)
    return sandbox ? remote(sandbox) : local
  }
  return {
    read: (path, range) => side(path).read(path, range),
    write: (path, bytes) => side(path).write(path, bytes),
    stat: (path) => side(path).stat(path),
    list: (path) => side(path).list(path),
    remove: (path) => side(path).remove(path),
    mkdir: (path) => side(path).mkdir(path),
    move: (from, to) =>
      router.sandboxFor(from) === router.sandboxFor(to)
        ? side(from).move(from, to)
        : Effect.fail(new Failed({ path: from, cause: new Error(`move across the Brain and a Sandbox: ${from} -> ${to}`) })),
  }
}

export function routedEnvironmentNode(options: {
  readonly router: Router
  /** The Sandbox spawner the exec-default file scripts run through (counted as the Environment seam). */
  readonly fileSpawner: (sandbox: string) => ChildProcessSpawner["Service"]
}) {
  const remote = new Map<string, FilesImpl>()
  const remoteFiles = (sandbox: string) => {
    let files = remote.get(sandbox)
    if (!files) remote.set(sandbox, (files = execDefaults(options.fileSpawner(sandbox))))
    return files
  }
  const layer = Layer.effect(
    Environment.Service,
    Effect.gen(function* () {
      // The routed process spawner (CrossSpawnSpawner.node is replaced too).
      const spawner = yield* ChildProcessSpawner
      return Environment.Service.of({
        files: routedFiles(makeFiles(makeLocalDriver(spawner)), options.router, remoteFiles),
        spawner,
      })
    }),
  )
  return makeLocationNode({ service: Environment.Service, layer, deps: [CrossSpawnSpawner.node] })
}
