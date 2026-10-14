/**
 * THROWAWAY SPIKE (ticket 22): the watcher seam. Replaces Watcher.nativeNode
 * (the backend under OpenCode's Watcher service) so a watch on a routed path
 * runs as a `fs.watch` inside the Sandbox's fs agent and streams events back,
 * while every other watch keeps the stock backend (fs.watch / Parcel on the
 * Brain). With it, `options.fs.filewatcher` stays on: config, `AGENTS.md`,
 * skills, git HEAD and Project plugins hot-reload from the Sandbox.
 */
import { Effect, Layer } from "effect"
import { Watcher } from "@opencode/core/filesystem/watcher"
import type { AgentClient } from "./agent-client"
import type { Router } from "./route"
import type { Stats } from "./stats"

export function routedWatcherLayer(options: { router: Router; agent: (sandbox: string) => AgentClient; stats?: Stats }) {
  return Layer.effect(
    Watcher.Native,
    Effect.gen(function* () {
      const stock = yield* Watcher.Native
      return Watcher.Native.of({
        subscribe: (input) => {
          const sandbox = options.router.sandboxFor(input.target)
          if (!sandbox) return stock.subscribe(input)
          const { publish, ...target } = input
          return Effect.promise(async () => {
            try {
              const stop = await options.agent(sandbox).watch(target.target, { type: target.type, names: target.names, ignore: target.ignore }, (event) => {
                if (event.error || !event.path || !event.type) return
                options.stats?.record("watch", event.type, 0, { detail: event.path })
                publish({ path: event.path, type: event.type as "create" | "update" | "delete" })
              })
              return { unsubscribe: stop, backend: `sandbox:${sandbox}` }
            } catch (error) {
              options.stats?.record("watch", "subscribe-failed", 0, { detail: target.target, error: String(error) })
              // Same as an unsupported backend: the subscriber stream ends instead of hanging.
              return undefined
            }
          })
        },
      })
    }),
  ).pipe(Layer.provide(Watcher.nativeLayer))
}
