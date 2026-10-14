import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { makePluginMirror } from "./plugin-mirror"
import { makeRouter } from "./route"

// The "Sandbox" is a second directory tree: a fake ssh rewrites the Brain root to
// the Sandbox root in the remote command, then runs it locally, so rsync really
// copies from one tree to the other at the "same path".
let root: string
let brain: string
let sandbox: string
let project: string
let mirror: ReturnType<typeof makePluginMirror>

const remote = (file: string) => file.replace(brain, sandbox)

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mirror-")))
  brain = path.join(root, "brain")
  sandbox = path.join(root, "sandbox")
  project = path.join(brain, "projects/acme/app")
  fs.mkdirSync(path.join(remote(project), ".opencode/plugins/lib"), { recursive: true })
  fs.mkdirSync(path.join(remote(project), ".opencode/node_modules/dep"), { recursive: true })
  fs.writeFileSync(path.join(remote(project), ".opencode/plugins/probe.ts"), "export default {}\n")
  fs.writeFileSync(path.join(remote(project), ".opencode/plugins/lib/word.ts"), "export const word = 'a'\n")
  fs.writeFileSync(path.join(remote(project), ".opencode/node_modules/dep/index.js"), "module.exports = 1\n")
  fs.writeFileSync(path.join(remote(project), "README.md"), "not a plugin\n")
  fs.mkdirSync(path.join(root, "bin"))
  fs.writeFileSync(
    path.join(root, "bin/ssh"),
    [
      "#!/bin/bash",
      // Drop ssh options and the host; rsync passes the remote command as separate words.
      'while [[ "$1" == -* ]]; do [[ "$1" == -o || "$1" == -l || "$1" == -p ]] && shift; shift; done; shift',
      `echo "$*" >> ${root}/ssh.log`,
      `exec bash -c "$(echo "$*" | sed 's#${brain}#${sandbox}#g')"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  )
  process.env.PATH = `${root}/bin:${process.env.PATH}`
  mirror = makePluginMirror({ router: makeRouter([{ prefix: project, sandbox: "sbx" }]) })
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe("plugin mirror", () => {
  test("copies the config dir, including its node_modules, to the same path on the Brain", async () => {
    await mirror.refresh(path.join(project, ".opencode"))
    expect(fs.readFileSync(path.join(project, ".opencode/plugins/lib/word.ts"), "utf8")).toBe("export const word = 'a'\n")
    expect(fs.existsSync(path.join(project, ".opencode/node_modules/dep/index.js"))).toBe(true)
    // Only the config dir: the rest of the Working copy stays off the Brain.
    expect(fs.existsSync(path.join(project, "README.md"))).toBe(false)
  })

  test("a change or a deletion on the Sandbox reaches the mirror on the next refresh", async () => {
    fs.writeFileSync(path.join(remote(project), ".opencode/plugins/lib/word.ts"), "export const word = 'b'\n")
    fs.rmSync(path.join(remote(project), ".opencode/plugins/probe.ts"))
    await mirror.refresh(path.join(project, ".opencode"))
    expect(fs.readFileSync(path.join(project, ".opencode/plugins/lib/word.ts"), "utf8")).toBe("export const word = 'b'\n")
    expect(fs.existsSync(path.join(project, ".opencode/plugins/probe.ts"))).toBe(false)
  })

  test("concurrent refreshes of one dir share one copy", async () => {
    fs.rmSync(path.join(root, "ssh.log"), { force: true })
    await Promise.all([mirror.refresh(path.join(project, ".opencode")), mirror.refresh(path.join(project, ".opencode"))])
    expect(fs.readFileSync(path.join(root, "ssh.log"), "utf8").trim().split("\n")).toHaveLength(1)
  })

  test("a config dir that is gone from the Sandbox is removed from the Brain", async () => {
    fs.rmSync(path.join(remote(project), ".opencode"), { recursive: true })
    await mirror.refresh(path.join(project, ".opencode"))
    expect(fs.existsSync(path.join(project, ".opencode"))).toBe(false)
  })

  test("refuses directories that aren't routed", async () => {
    await expect(mirror.refresh(path.join(brain, "elsewhere/.opencode"))).rejects.toThrow("not routed")
  })
})
