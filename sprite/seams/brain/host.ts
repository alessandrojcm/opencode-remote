/**
 * THROWAWAY SPIKE (ticket 24): the contract between our server and a Brain plugin file.
 *
 * A Brain plugin ships as its own file beside the server bundle. It exports
 * `serverVersion` (the loader refuses a file built for another server) and a
 * default factory that takes the server's `BrainHost` and returns an ordinary
 * Promise plugin. The host is how a Brain plugin gets what the documented plugin
 * API lacks, here the process-wide list of busy Sessions.
 */
import type { Plugin as PromisePlugin } from "@opencode/plugin"

export const SERVER_VERSION = "seams-2.0.29+24"

export interface BrainHost {
  readonly serverVersion: string
  /** The Control plane's RPC Location, booted at startup. */
  readonly brainDir: string
  /** Every busy Session in the process (`Session.Service.active`), across Locations. */
  readonly activeSessions: () => Promise<readonly string[]>
  readonly log: (scope: string, message: string, extra?: unknown) => void
}

export interface BrainPluginModule {
  readonly serverVersion: string
  readonly default: (host: BrainHost) => PromisePlugin.Plugin
}
