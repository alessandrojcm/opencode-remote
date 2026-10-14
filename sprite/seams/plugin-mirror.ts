/**
 * THROWAWAY SPIKE (ticket 22): Project plugins. OpenCode's plugin loader is
 * the one part of discovery that can't be routed: `plugin/module.ts` and
 * `@opencode/plugin`'s source tracker use raw node:fs, `Bun.resolveSync`,
 * `Bun.Transpiler` and `import()` against the Brain's disk, and plugins run in
 * the Brain's process anyway. So a Project's config dir (`.opencode/`, with its
 * `node_modules`) is mirrored to the same path on the Brain, with
 * `rsync --delete` over the ssh master, every time OpenCode discovers plugins
 * there. Nothing else of the Working copy is copied.
 */
import fs from "node:fs/promises"
import path from "node:path"
import type { Router } from "./route"
import type { Stats } from "./stats"

const SSH = "ssh -T -o BatchMode=yes"

async function run(argv: string[]) {
  const child = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", env: process.env })
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
  return { code, stderr: stderr.trim() }
}

export function makePluginMirror(options: { router: Router; stats?: Stats }) {
  const inflight = new Map<string, Promise<void>>()

  const copy = async (directory: string, sandbox: string) => {
    const started = performance.now()
    await fs.mkdir(path.dirname(directory), { recursive: true })
    // --checksum: an edit within the same second that keeps the size would pass rsync's quick check.
    const synced = await run(["rsync", "-a", "--checksum", "--delete", "-e", SSH, `${sandbox}:${directory}/`, `${directory}/`])
    let outcome = "synced"
    if (synced.code !== 0) {
      const exists = await run([...SSH.split(" "), sandbox, `test -d ${JSON.stringify(directory)}`])
      if (exists.code === 0) throw new Error(`plugin mirror of ${directory} failed: ${synced.stderr}`)
      // Gone from the Sandbox, so gone from the Brain too (always inside a routed prefix).
      await fs.rm(directory, { recursive: true, force: true })
      outcome = "removed"
    }
    options.stats?.record("mirror", outcome, performance.now() - started, { detail: directory })
  }

  return {
    /** Make `directory` on the Brain an exact copy of the same path on its Sandbox. */
    refresh: (directory: string): Promise<void> => {
      const sandbox = options.router.sandboxFor(directory)
      if (!sandbox) return Promise.reject(new Error(`${directory} is not routed to a Sandbox`))
      let pending = inflight.get(directory)
      if (!pending) {
        pending = copy(directory, sandbox).finally(() => inflight.delete(directory))
        inflight.set(directory, pending)
      }
      return pending
    },
  }
}

export type PluginMirror = ReturnType<typeof makePluginMirror>
