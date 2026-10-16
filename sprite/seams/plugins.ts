/**
 * THROWAWAY SPIKE (ticket 22): the Project plugin seam. Decorates
 * ConfigPluginSource.node (same deps) so that, every time the plugin
 * supervisor asks for plugin operations, the routed config dirs (`.opencode/`
 * and friends) and any routed configured plugin directory are first mirrored
 * to the Brain (plugin-mirror.ts). The stock scan then runs as usual: its
 * `Host.resolve` and the loader's `stat`/`import()` find the mirror, while the
 * routed FSUtil still reads discovery from the Sandbox itself.
 */
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer } from "effect"
import { ConfigPluginSource } from "@opencode/core/config/plugin/source"
import { Config } from "@opencode/core/config"
import { Location } from "@opencode/core/location"
import type { Entry } from "@opencode/schema/config"
import type { PluginGuard } from "./plugin-guard"
import type { PluginMirror } from "./plugin-mirror"
import type { Router } from "./route"
import { guardOperations } from "./brain/guard"

/** The directories a plugin activation needs on the Brain, mirroring ConfigPluginSource's own scan rules. */
export function pluginRoots(entries: readonly Entry[], locationDirectory: string, router: Router): string[] {
  const roots = new Set<string>()
  for (const entry of entries) {
    if (entry.type === "directory") {
      // Config dirs only (.opencode, .claude, .agents): never a whole Working copy.
      if (path.basename(entry.path).startsWith(".") && router.sandboxFor(entry.path)) roots.add(entry.path)
      continue
    }
    const directory = entry.path ? path.dirname(entry.path) : locationDirectory
    for (const plugin of entry.info.plugins ?? []) {
      const spec = typeof plugin === "string" ? plugin : plugin.package
      if (spec.startsWith("-")) continue
      const target = spec.startsWith("file://")
        ? fileURLToPath(spec)
        : spec.startsWith("./") || spec.startsWith("../")
          ? path.resolve(directory, spec)
          : path.isAbsolute(spec)
            ? spec
            : undefined
      if (!target) continue
      const sandbox = router.sandboxFor(target)
      // A configured plugin directory, but never a routed prefix itself (a whole Working copy).
      if (sandbox && !router.routes.some((route) => route.prefix === path.resolve(target))) roots.add(target)
    }
  }
  // A configured plugin inside a mirrored config dir is already covered.
  return [...roots].filter((root) => ![...roots].some((other) => other !== root && root.startsWith(other + "/")))
}

export function routedPluginSourceReplacement(options: {
  router: Router
  mirror: PluginMirror
  guard?: PluginGuard
  /** Ticket 24: Brain plugin IDs that config `remove`s can't switch off (empty = guard off). */
  brainGuarded?: () => readonly string[]
}) {
  return ConfigPluginSource.node.replace(
    ConfigPluginSource.node.mapLayer(
      (layer) =>
        Layer.effect(
          ConfigPluginSource.Service,
          Effect.gen(function* () {
            const source = yield* ConfigPluginSource.Service
            const config = yield* Config.Service
            const location = yield* Location.Service
            const mirror = Effect.fn("SpikePluginMirror.refresh")(function* () {
              const roots = pluginRoots(yield* config.entries(), location.directory, options.router)
              yield* Effect.forEach(
                roots,
                (root) =>
                  Effect.tryPromise(() => options.mirror.refresh(root)).pipe(
                    Effect.catch((cause) => Effect.logWarning("plugin mirror failed", { root, cause })),
                  ),
                { concurrency: "unbounded" },
              )
            })
            // Ticket 23: after the mirror, so a Project plugin is scanned as it will load.
            const guard = (operations: readonly ConfigPluginSource.Operation[]) =>
              Effect.sync(() => {
                for (const operation of operations) {
                  if (operation.type !== "add" || !path.isAbsolute(operation.target)) continue
                  try {
                    options.guard?.check(operation.target)
                  } catch (cause) {
                    console.warn(`[spike] plugin guard failed for ${operation.target}`, cause)
                  }
                }
              })
            return ConfigPluginSource.Service.of({
              ...source,
              operations: () =>
                mirror().pipe(
                  Effect.andThen(source.operations()),
                  Effect.tap(guard),
                  Effect.map((operations) => guardOperations(operations, options.brainGuarded?.() ?? [])),
                ),
            })
          }),
        ).pipe(Layer.provide(layer)) as never,
    ),
  )
}
