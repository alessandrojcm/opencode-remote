/**
 * THROWAWAY SPIKE (ticket 24): `brain.reset-tool`, an unguarded Brain plugin, so
 * the guard test can show that config can still switch an unguarded one off.
 */
import { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { SERVER_VERSION, type BrainHost } from "../host"

export const serverVersion = SERVER_VERSION

export default (host: BrainHost) =>
  Plugin.define({
    id: "brain.reset-tool",
    setup: async (ctx) => {
      host.log("brain.reset-tool", "setup", { directory: ctx.location.directory })
      await ctx.tool.transform((tools) => {
        tools.add({
          name: "sandbox_reset",
          options: { codemode: false },
          description: "Spike stand-in for the Sandbox Reset tool. Does nothing.",
          input: Schema.Struct({}),
          output: Schema.Struct({ ok: Schema.Boolean }),
          execute: async () => ({ output: { ok: true }, content: "noop" }),
        })
      })
    },
  })
