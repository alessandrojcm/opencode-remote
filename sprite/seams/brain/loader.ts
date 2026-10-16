/**
 * THROWAWAY SPIKE (ticket 24): loads Brain plugin files and registers them with
 * `SdkPlugins.register`. Each load imports the file under a fresh `?r=` query so
 * Bun evaluates the new version, checks `serverVersion`, adapts the Promise
 * plugin with `fromPromise` and registers it. Registering an ID again replaces
 * it in every booted Location. A file that fails to import, or targets another
 * server, is never registered, so the running version stays.
 */
import { pathToFileURL } from "node:url"
import type { Plugin as EffectPlugin } from "@opencode/plugin/effect/plugin"
import { fromPromise } from "@opencode/plugin/promise/adapter"
import type { BrainHost, BrainPluginModule } from "./host"

export type LoadResult =
  | { readonly ok: true; readonly id: string; readonly file: string; readonly revision: number }
  | { readonly ok: false; readonly file: string; readonly error: string }

export function makeBrainLoader(options: {
  readonly host: BrainHost
  readonly register: (plugin: EffectPlugin) => Promise<void>
  readonly import?: (url: string) => Promise<unknown>
}) {
  let revision = 0
  const loaded = new Map<string, { file: string; revision: number; at: string }>()
  const load = async (file: string): Promise<LoadResult> => {
    const url = `${pathToFileURL(file).href}?r=${++revision}`
    try {
      const module = (await (options.import ?? ((u) => import(u)))(url)) as Partial<BrainPluginModule>
      if (module.serverVersion !== options.host.serverVersion)
        throw new Error(`built for server ${module.serverVersion ?? "(none)"}, this is ${options.host.serverVersion}`)
      if (typeof module.default !== "function") throw new Error("no default factory export")
      const plugin = module.default(options.host)
      if (!plugin?.id?.startsWith("brain.")) throw new Error(`Brain plugin IDs start with brain., got ${plugin?.id}`)
      await options.register(fromPromise(plugin))
      loaded.set(plugin.id, { file, revision, at: new Date().toISOString() })
      options.host.log("loader", "registered", { id: plugin.id, file, revision })
      return { ok: true, id: plugin.id, file, revision }
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause)
      options.host.log("loader", "refused", { file, error })
      return { ok: false, file, error }
    }
  }
  return { load, loaded: () => Object.fromEntries(loaded) }
}
