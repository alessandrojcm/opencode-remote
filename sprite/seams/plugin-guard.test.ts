import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { makePluginGuard, pluginEntrypoint, scanPlugin } from "./plugin-guard"

let root: string
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), text)
  return path.join(root, file)
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plugin-guard-")))
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

test("flags direct file and process APIs, through relative imports", () => {
  write("lib/run.ts", `import { execSync } from "node:child_process"\nexport const head = () => execSync("git rev-parse HEAD")\n`)
  const entry = write(
    "direct.ts",
    [
      `import fs from "node:fs/promises"`,
      `import { $, spawn as sp } from "bun"`,
      `import { head } from "./lib/run.ts"`,
      `export default { id: "direct", setup: async () => {`,
      `  await fs.readFile("package.json"); await Bun.$\`node -v\`; Bun.spawn(["ls"]); await Bun.file("x").text(); head()`,
      `} }`,
    ].join("\n"),
  )
  const found = scanPlugin(entry).map((finding) => `${path.relative(root, finding.file)}: ${finding.what}`)
  expect(found.toSorted()).toEqual(
    [
      `direct.ts: import "node:fs/promises"`,
      `direct.ts: import { $ } from "bun"`,
      `direct.ts: import { spawn } from "bun"`,
      `direct.ts: Bun.$`,
      `direct.ts: Bun.spawn`,
      `direct.ts: Bun.file`,
      `lib/run.ts: import "node:child_process"`,
    ].toSorted(),
  )
})

test("a plugin that uses the sandbox module, or mentions Bun.spawn in a comment, is clean", () => {
  const entry = write(
    "clean.ts",
    `// Don't use Bun.spawn or node:fs here.\nimport { sandbox } from "@remote-opencode/sandbox"\nimport type { Stats } from "node:fs"\nexport default { id: "clean", setup: (ctx: any) => sandbox(ctx.location.directory).run(["node", "-v"]) }\n`,
  )
  expect(scanPlugin(entry)).toEqual([])
})

test("node_modules are not scanned", () => {
  write("pkg/node_modules/dep/index.js", `require("child_process")\n`)
  const entry = write("pkg/index.ts", `import "./node_modules/dep/index.js"\nexport default { id: "pkg" }\n`)
  expect(scanPlugin(entry)).toEqual([])
})

test("a package directory resolves to its server entrypoint", () => {
  write("dirplugin/package.json", JSON.stringify({ name: "dirplugin", type: "module", exports: { "./server": "./server.ts" } }))
  write("dirplugin/server.ts", `import { spawnSync } from "node:child_process"\nexport default { id: "dirplugin" }\n`)
  expect(pluginEntrypoint(path.join(root, "dirplugin"))).toBe(path.join(root, "dirplugin/server.ts"))
})

test("the guard warns once per plugin, and again only when its findings change", () => {
  const logs: string[] = []
  const guard = makePluginGuard((message) => logs.push(message))
  const entry = write("changing.ts", `import fs from "fs"\nexport default { id: "changing" }\n`)
  guard.check(entry)
  guard.check(entry)
  expect(logs).toHaveLength(1)
  expect(logs[0]).toContain(`plugin ${entry} uses direct file or process APIs`)
  expect(logs[0]).toContain(`@remote-opencode/sandbox`)
  expect(guard.snapshot()).toEqual({ [entry]: [{ file: entry, what: `import "fs"` }] })
  write("changing.ts", `export default { id: "changing" }\n`)
  guard.check(entry)
  expect(logs).toHaveLength(1)
  expect(guard.snapshot()).toEqual({})
})
