/**
 * THROWAWAY SPIKE (ticket 19): the Sprites Workspace driver. One Workspace per
 * Project Sandbox; the binding names the Sandbox Sprite (an ssh Host alias the
 * Brain's setup-brain.sh wrote). No file overrides: Workspace.connect then runs
 * OpenCode's exec-default file scripts through the spawner, so every file
 * operation happens on the Sandbox too.
 */
import { Effect, Layer } from "effect"
import * as Spawner from "effect/process/ChildProcessSpawner"
import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node"
import { WorkspaceDriver } from "@opencode/core/workspace/driver"
import { makeSandboxSpawner } from "./spawner"

const localSpawner = Layer.provide(NodeChildProcessSpawner.layer, Layer.merge(NodeFileSystem.layer, NodePath.layer))

export const SANDBOX = Bun.env.SPIKE_SANDBOX ?? "sbx-hono-2"

export const spritesDriver = WorkspaceDriver.make({
  create: () => Effect.succeed({ binding: { sandbox: SANDBOX } }),
  connect: ({ binding }) =>
    Effect.gen(function* () {
      const local = yield* Spawner.ChildProcessSpawner
      const sandbox = String((binding as { sandbox?: string }).sandbox ?? SANDBOX)
      console.log(`[driver] connect ${sandbox}`)
      return { spawner: makeSandboxSpawner(local, sandbox) }
    }).pipe(Effect.provide(localSpawner)) as never,
  suspendForIdle: () => Effect.void,
  destroy: () => Effect.void,
})
