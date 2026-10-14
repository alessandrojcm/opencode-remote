import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { provides } from "@opencode/plugin/runtime"
import { createPluginSources } from "@opencode/plugin/source"
import { MODULE_NAME, provideSandboxModule } from "./sandbox-api"

// Delivery only: a plugin's `import ... from "@remote-opencode/sandbox"` gets the
// server's exports, even with the published package installed beside it.
let root: string
const provided = { sandbox: (directory: string) => ({ remote: true, host: "sbx", directory }) }

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-delivery-")))
  fs.mkdirSync(path.join(root, ".opencode/plugins"), { recursive: true })
  fs.writeFileSync(
    path.join(root, ".opencode/plugins/uses-sandbox.ts"),
    `import { sandbox } from "${MODULE_NAME}"\nexport default { id: "uses-sandbox", box: sandbox("/projects/x") }\n`,
  )
  provideSandboxModule(provided)
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

test("the virtual module wins over an installed copy of the package", async () => {
  const installed = path.join(root, ".opencode/node_modules/@remote-opencode/sandbox")
  fs.mkdirSync(path.dirname(installed), { recursive: true })
  fs.cpSync(path.join(import.meta.dir, "sandbox"), installed, { recursive: true })
  const module = await import(path.join(root, ".opencode/plugins/uses-sandbox.ts"))
  expect(module.default.box).toEqual({ remote: true, host: "sbx", directory: "/projects/x" })
  fs.rmSync(path.join(root, ".opencode/node_modules"), { recursive: true })
})

test("prepareSource treats it like effect and @opencode/plugin, not as a missing package", async () => {
  expect(provides(MODULE_NAME)).toBe(true)
  const watched: string[] = []
  const sources = createPluginSources(async (file) => void watched.push(file))
  const loaded = (await sources.read(pathToFileURL(path.join(root, ".opencode/plugins/uses-sandbox.ts")).href)) as { module: any }
  expect(loaded.module.default.box.remote).toBe(true)
  expect(watched).toEqual([path.join(root, ".opencode/plugins/uses-sandbox.ts")])
  sources.dispose()
})
