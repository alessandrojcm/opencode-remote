// Ticket 24 edges: a Project plugin with a slow tool, so a Brain plugin release can
// restart it while the tool is running. Lives in the Project's .opencode/plugins/ on
// the Sandbox; the server mirrors it to the Brain, where plugin code runs.
import { Plugin } from "@opencode/plugin"
import { Schema } from "effect"

const log = (m: string, e?: unknown) => console.log(`[slow-tool] ${new Date().toISOString()} ${m}${e === undefined ? "" : ` ${JSON.stringify(e)}`}`)

export default Plugin.define({
  id: "slow-tool",
  setup: async (ctx) => {
    const instance = crypto.randomUUID().slice(0, 8)
    let alive = true
    log("setup", { instance, directory: ctx.location.directory })
    await ctx.tool.transform((tools) => {
      tools.add({
        name: "slow_tool",
        options: { codemode: false },
        description: "Waits 40 seconds, then reports. Takes no arguments. Call it when asked to run the slow tool.",
        input: Schema.Struct({}),
        output: Schema.Struct({ report: Schema.String }),
        execute: async () => {
          const seconds = 40
          log("execute start", { instance, seconds })
          await new Promise((r) => setTimeout(r, seconds * 1000))
          const report = JSON.stringify({ instance, seconds, aliveAtEnd: alive })
          log("execute end", { instance, aliveAtEnd: alive })
          return { output: { report }, content: report }
        },
      })
    })
    return () => {
      alive = false
      log("cleanup", { instance })
    }
  },
})
