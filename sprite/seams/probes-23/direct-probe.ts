// Ticket 23 probe: the same work with direct node:fs and Bun.spawn, which run on
// the Brain. The guardrail should flag it. Lives only on the Sandbox.
import { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { readFile } from "node:fs/promises"

const attempt = async (run: () => Promise<unknown>) => {
  try {
    return { ok: await run() }
  } catch (error: any) {
    return { error: error?.code ?? String(error) }
  }
}

export default Plugin.define({
  id: "direct-probe",
  setup: async (ctx) => {
    await ctx.tool.transform((tools) => {
      tools.add({
        name: "direct_probe",
        options: { codemode: false },
        description: "Runs the direct probe. Call it when asked to run the direct probe.",
        input: Schema.Struct({}),
        output: Schema.Struct({ report: Schema.String }),
        execute: async () => {
          const dir = ctx.location.directory
          const report = JSON.stringify({
            read: await attempt(async () => JSON.parse(await readFile(`${dir}/package.json`, "utf8")).name),
            git: await attempt(async () => {
              const child = Bun.spawn(["git", "rev-parse", "HEAD"], { cwd: dir, stdout: "pipe", stderr: "pipe" })
              return { code: await child.exited, out: (await new Response(child.stdout).text()).trim() }
            }),
            hostname: await attempt(async () => (await Bun.$`hostname`.text()).trim()),
          })
          console.log(`[direct-probe] ${report}`)
          return { output: { report }, content: report }
        },
      })
    })
  },
})
