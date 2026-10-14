import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import * as Spawner from "effect/process/ChildProcessSpawner"
import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node"
import { makeAgentClient } from "./agent-client"
import { makeRouter } from "./route"
import { makeSandboxBackend, makeSandboxModule } from "./sandbox-api"
import { makeSandboxSpawner } from "./spawner"
import { makeStats } from "./stats"
import { sandbox as localSandbox } from "./sandbox/index.js"
import type { Sandbox } from "./sandbox/index.js"

// Same seams as spawner.test.ts and agent-client.test.ts: the fs agent runs with
// local node, and a fake `ssh` on PATH runs the remote line locally with
// SANDBOX=1, so the remote half (pid file, cd, env, exec) runs for real.
const AGENT = path.join(import.meta.dir, "dist/fs-agent.js")
const localLayer = Layer.provide(NodeChildProcessSpawner.layer, Layer.merge(NodeFileSystem.layer, NodePath.layer))
const stats = makeStats()
const agent = makeAgentClient({ name: "sbx", argv: async () => ["node", AGENT] })
let root: string
let project: string
let brain: string
let routed: typeof import("./sandbox/index.js")

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-api-")))
  project = path.join(root, "projects/acme/app")
  brain = path.join(root, "brain")
  fs.mkdirSync(path.join(project, "src"), { recursive: true })
  fs.mkdirSync(brain)
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"app"}\n')
  fs.writeFileSync(path.join(brain, "notes.txt"), "on the brain\n")
  fs.mkdirSync(path.join(root, "bin"))
  fs.writeFileSync(
    path.join(root, "bin/ssh"),
    `#!/bin/bash\nfor last; do :; done\necho "$*" >> ${root}/ssh.log\nexec bash -c "export SANDBOX=1; $last"\n`,
    { mode: 0o755 },
  )
  process.env.PATH = `${root}/bin:${process.env.PATH}`
  const local = await Effect.runPromise(Effect.provide(Spawner.ChildProcessSpawner, localLayer))
  const backend = makeSandboxBackend({ sandbox: "sbx", agent, spawner: makeSandboxSpawner(local, "sbx", { stats, seam: "plugin" }), stats })
  routed = makeSandboxModule({ router: makeRouter([{ prefix: project, sandbox: "sbx" }]), backend: () => backend })
})
afterAll(() => {
  agent.close()
  fs.rmSync(root, { recursive: true, force: true })
})

// Both implementations must behave the same; only `remote`, `host` and where it runs differ.
for (const [name, make, where] of [
  ["local package", (dir: string) => localSandbox(dir), "0"],
  ["routed module", (dir: string) => routed.sandbox(dir), "1"],
] as const) {
  describe(name, () => {
    let box: Sandbox
    beforeAll(() => {
      box = make(project)
    })

    test("reports where it runs", () => {
      expect(box.remote).toBe(where === "1")
      expect(box.host).toBe(where === "1" ? "sbx" : "local")
      expect(box.directory).toBe(project)
    })

    test("reads, writes, lists and stats relative to its directory", async () => {
      expect(JSON.parse(await box.readText("package.json"))).toEqual({ name: "app" })
      await box.write(`src/${name}.txt`, "written")
      await box.write(`src/${name}.bin`, new Uint8Array([0, 255, 1]))
      expect(fs.readFileSync(path.join(project, `src/${name}.txt`), "utf8")).toBe("written")
      expect([...(await box.read(`src/${name}.bin`))]).toEqual([0, 255, 1])
      expect(await box.list("src")).toContainEqual({ name: `${name}.txt`, type: "file" })
      expect(await box.list()).toContainEqual({ name: "src", type: "directory" })
      expect(await box.stat("package.json")).toMatchObject({ type: "file", size: 15 })
      expect(await box.stat(project)).toMatchObject({ type: "directory" })
    })

    test("fails with node's errno codes", async () => {
      expect(await box.read("missing").catch((error) => error.code)).toBe("ENOENT")
      expect(await box.stat("missing").catch((error) => error.code)).toBe("ENOENT")
      expect(await box.list("package.json").catch((error) => error.code)).toBe("ENOTDIR")
      expect(await box.write("no/such/dir.txt", "x").catch((error) => error.code)).toBe("ENOENT")
    })

    test("runs an argv in its directory, with env, and returns the exit code", async () => {
      const result = await box.run(["sh", "-c", 'echo "${SANDBOX:-0}:$(pwd):$GREETING"; echo oops >&2; exit 4'], { env: { GREETING: "it's me" } })
      expect(result).toEqual({ code: 4, stdout: `${where}:${project}:it's me\n`, stderr: "oops\n" })
    })

    test("runs a string through sh -c, with a relative cwd", async () => {
      expect((await box.run("pwd && echo $((1 + 2))", { cwd: "src" })).stdout).toBe(`${path.join(project, "src")}\n3\n`)
    })

    test("passes stdin, and closes it when there is none", async () => {
      expect((await box.run(["cat"], { stdin: "piped in" })).stdout).toBe("piped in")
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode("a"))
          controller.enqueue(new TextEncoder().encode("b"))
          controller.close()
        },
      })
      expect((await box.run(["cat"], { stdin: stream })).stdout).toBe("ab")
      expect(await box.run(["cat"])).toEqual({ code: 0, stdout: "", stderr: "" })
    })

    test("a missing command or cwd exits 127", async () => {
      expect((await box.run(["definitely-not-a-command-x"])).code).toBe(127)
      expect((await box.run(["true"], { cwd: "missing" })).code).toBe(127)
    })

    test("streams stdout before the process exits", async () => {
      const execution = box.exec("echo first; sleep 2; echo second")
      const reader = execution.stdout.getReader()
      const started = performance.now()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toBe("first\n")
      expect(performance.now() - started).toBeLessThan(1500)
      let rest = ""
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value)
      expect(rest).toBe("second\n")
      expect(await execution.exited).toBe(0)
    })

    test("an abort signal stops the process", async () => {
      const controller = new AbortController()
      const execution = box.exec(["sleep", "30"], { signal: controller.signal })
      await Bun.sleep(300)
      const started = performance.now()
      controller.abort()
      const code = await execution.exited
      expect(code).not.toBe(0)
      expect(performance.now() - started).toBeLessThan(5000)
    })
  })
}

describe("routing", () => {
  test("file calls and processes in the Project go to the Sandbox", async () => {
    stats.reset()
    const box = routed.sandbox(project)
    await box.readText("package.json")
    await box.run(["true"])
    const snapshot = stats.snapshot().plugin
    expect(snapshot.byKey).toMatchObject({ readFile: { calls: 1 }, true: { calls: 1 } })
  })

  test("a path outside every route stays local, even from a Sandbox handle", async () => {
    stats.reset()
    const box = routed.sandbox(project)
    expect(await box.readText(path.join(brain, "notes.txt"))).toBe("on the brain\n")
    expect((await box.run('echo "${SANDBOX:-0}"', { cwd: brain })).stdout).toBe("0\n")
    expect(stats.snapshot().plugin.calls).toBe(0)
  })

  test("a handle on a Brain directory is local", async () => {
    const box = routed.sandbox(brain)
    expect(box.remote).toBe(false)
    expect((await box.run('echo "${SANDBOX:-0}"')).stdout).toBe("0\n")
  })
})

test("the package runs under plain node, so it needs nothing from Bun", async () => {
  const script = `import("${path.join(import.meta.dir, "sandbox/index.js")}").then(async ({ sandbox }) => {
    const box = sandbox(${JSON.stringify(project)})
    const { stdout } = await box.run(["node", "-p", "process.cwd()"])
    console.log(JSON.stringify({ remote: box.remote, name: JSON.parse(await box.readText("package.json")).name, cwd: stdout.trim() }))
  })`
  const child = Bun.spawn(["node", "--input-type=module", "-e", script], { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect(stderr).toBe("")
  expect(code).toBe(0)
  expect(JSON.parse(stdout)).toEqual({ remote: false, name: "app", cwd: project })
})
