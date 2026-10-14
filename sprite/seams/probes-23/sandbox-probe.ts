// Ticket 23 probe: a Project plugin that does real work on its Project through
// @remote-opencode/sandbox. Lives only on the Sandbox.
import { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { sandbox } from "@remote-opencode/sandbox"

export default Plugin.define({
  id: "sandbox-probe",
  setup: async (ctx) => {
    const box = sandbox(ctx.location.directory)
    console.log(`[sandbox-probe] loaded remote=${box.remote} host=${box.host} dir=${box.directory}`)
    await ctx.tool.transform((tools) => {
      tools.add({
        name: "sandbox_probe",
        options: { codemode: false },
        description: "Runs the sandbox probe. Call it when asked to run the sandbox probe.",
        input: Schema.Struct({}),
        output: Schema.Struct({ report: Schema.String }),
        execute: async () => {
          const started = performance.now()
          const time = async <A>(label: string, run: () => Promise<A>) => {
            const at = performance.now()
            const value = await run()
            timings[label] = Math.round(performance.now() - at)
            return value
          }
          const timings: Record<string, number> = {}
          const name = await time("read", async () => JSON.parse(await box.readText("package.json")).name)
          const head = await time("git", async () => (await box.run(["git", "rev-parse", "HEAD"])).stdout.trim())
          const node = await time("node", async () => (await box.run(["node", "-v"])).stdout.trim())
          const where = await time("hostname", async () => (await box.run("hostname; pwd")).stdout.trim().split("\n"))
          const stamp = new Date().toISOString()
          await time("write", () => box.write("sandbox-probe.txt", `written by sandbox-probe at ${stamp}\n`))
          await time("write-opencode", () => box.write(".opencode/sandbox-probe.out", `${stamp}\n`))
          const listed = await time("list", async () => (await box.list(".opencode")).map((entry) => entry.name).sort())
          const report = JSON.stringify({ remote: box.remote, host: box.host, name, head, node, hostname: where[0], cwd: where[1], stamp, listed, timings, totalMs: Math.round(performance.now() - started) })
          console.log(`[sandbox-probe] ${report}`)
          return { output: { report }, content: report }
        },
      })
    })
  },
})
