import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, FileSystem, Layer } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { FSUtil } from "@opencode/util/fs-util"
import { makeAgentClient } from "./agent-client"
import { makeRemoteFileSystem } from "./remote-fs"
import { routedFSUtilLayer } from "./routed-fs"
import { makeRouter } from "./route"
import { makeStats } from "./stats"

// The "Sandbox" is a local fs agent; the routing shows in the counters.
const AGENT = path.join(import.meta.dir, "dist/fs-agent.js")
const client = makeAgentClient({ name: "local", argv: async () => ["node", AGENT] })
const stats = makeStats()
let root: string
let project: string
let brain: string
let run: <A, E>(effect: Effect.Effect<A, E, FSUtil.Service>) => Promise<A>

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routed-fs-")))
  project = path.join(root, "projects/acme/app")
  brain = path.join(root, "brain")
  fs.mkdirSync(path.join(project, ".opencode/agents"), { recursive: true })
  fs.mkdirSync(path.join(project, "src"), { recursive: true })
  fs.mkdirSync(path.join(project, ".git"))
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# project\n")
  fs.writeFileSync(path.join(project, ".opencode/agents/probe.md"), "probe\n")
  fs.mkdirSync(brain)
  fs.writeFileSync(path.join(brain, "global.md"), "global\n")
  const local = await Effect.runPromise(Effect.provide(FileSystem.FileSystem, NodeFileSystem.layer))
  const remote = makeRemoteFileSystem(client, stats)
  const layer = routedFSUtilLayer({ local, router: makeRouter([{ prefix: project, sandbox: "sbx" }]), remote: () => remote, stats })
  run = (effect) => Effect.runPromise(Effect.provide(effect, layer as Layer.Layer<FSUtil.Service>))
})
afterAll(() => {
  client.close()
  fs.rmSync(root, { recursive: true, force: true })
})

const remoteCalls = () => stats.snapshot().fsutil.calls

describe("routed FSUtil", () => {
  test("Brain paths never reach the Sandbox", async () => {
    stats.reset()
    expect(await run(FSUtil.use.readFileStringSafe(path.join(brain, "global.md")))).toBe("global\n")
    expect(await run(FSUtil.use.isDir(brain))).toBe(true)
    expect(remoteCalls()).toBe(0)
  })

  test("Sandbox paths go to the agent", async () => {
    stats.reset()
    expect(await run(FSUtil.use.readFileStringSafe(path.join(project, "AGENTS.md")))).toBe("# project\n")
    expect(await run(FSUtil.use.readFileStringSafe(path.join(project, "missing.md")))).toBeUndefined()
    expect(await run(FSUtil.use.isDir(path.join(project, "src")))).toBe(true)
    expect(await run(FSUtil.use.resolve(path.join(project, "src/../src")))).toBe(path.join(project, "src"))
    expect(stats.snapshot().fsutil.byKey).toMatchObject({ readFile: { calls: 2 }, stat: { calls: 1 }, realPath: { calls: 1 } })
  })

  test("up() walks from the Sandbox onto the Brain", async () => {
    stats.reset()
    const found = await run(FSUtil.use.up({ targets: [".git"], start: path.join(project, "src"), mode: "first" }))
    expect(found).toEqual([path.join(project, ".git")])
    expect(remoteCalls()).toBe(2)
  })

  test("readDirectoryEntries, scan and globUp go to the agent under the project", async () => {
    stats.reset()
    const entries = await run(FSUtil.use.readDirectoryEntries(project))
    expect(entries).toContainEqual({ name: ".opencode", type: "directory" })
    const scanned = await run(FSUtil.use.scan("agents/*.md", { cwd: path.join(project, ".opencode"), absolute: true }))
    expect(scanned).toEqual([path.join(project, ".opencode/agents/probe.md")])
    const up = await run(FSUtil.use.globUp("AGENTS.md", path.join(project, "src"), root))
    expect(up).toEqual([path.join(project, "AGENTS.md")])
    const keys = stats.snapshot().fsutil.byKey
    expect(keys.readDirectoryEntries.calls).toBe(1)
    // scan once, then globUp: src and the project root on the Sandbox, the rest on the Brain.
    expect(keys.scan.calls).toBe(3)
  })

  test("writes through ensureDir and writeWithDirs land on the Sandbox and read back at once", async () => {
    stats.reset()
    const file = path.join(project, "deep/new/file.txt")
    await run(FSUtil.use.writeWithDirs(file, "one"))
    fs.writeFileSync(file, "two")
    expect(await run(FSUtil.use.readFileStringSafe(file))).toBe("two")
    expect(remoteCalls()).toBeGreaterThanOrEqual(3)
  })

  test("a copy across the Brain and the Sandbox is a read plus a write, and is counted", async () => {
    stats.reset()
    await run(FSUtil.use.copyFile(path.join(brain, "global.md"), path.join(project, "copied.md")))
    expect(fs.readFileSync(path.join(project, "copied.md"), "utf8")).toBe("global\n")
    expect(stats.snapshot().leak.byKey).toMatchObject({ "copyFile:cross": { calls: 1 } })
    const renamed = await run(FSUtil.use.rename(path.join(brain, "global.md"), path.join(project, "x.md")).pipe(Effect.flip))
    expect(renamed.reason._tag).toBe("BadArgument")
  })

  test("NotFound keeps its reason", async () => {
    const error = await run(FSUtil.use.stat(path.join(project, "nope")).pipe(Effect.flip))
    expect(error.reason._tag).toBe("NotFound")
    expect(await run(FSUtil.use.exists(path.join(project, "nope")))).toBe(false)
  })
})
