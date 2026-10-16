import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer, Stream } from "effect"
import { ChildProcess } from "effect/process"
import * as Spawner from "effect/process/ChildProcessSpawner"
import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node"
import { makeRoutedSpawner, makeSandboxSpawner, sweepLine } from "./spawner"
import { makeRouter } from "./route"
import { makeStats } from "./stats"

// A fake `ssh` on PATH that runs the remote line locally, so the whole remote
// half (pid file, cd, env, exec) runs for real without a Sandbox.
let root: string
let project: string
const stats = makeStats()
const localLayer = Layer.provide(NodeChildProcessSpawner.layer, Layer.merge(NodeFileSystem.layer, NodePath.layer))
let spawner: Spawner.ChildProcessSpawner["Service"]

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spawner-")))
  project = path.join(root, "projects/acme/app")
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(path.join(root, "bin"))
  fs.writeFileSync(
    path.join(root, "bin/ssh"),
    `#!/bin/bash\nfor last; do :; done\necho "$*" >> ${root}/ssh.log\nexec bash -c "export SANDBOX=1; $last"\n`,
    { mode: 0o755 },
  )
  process.env.PATH = `${root}/bin:${process.env.PATH}`
  const local = await Effect.runPromise(Effect.provide(Spawner.ChildProcessSpawner, localLayer))
  const remote = makeSandboxSpawner(local, "sbx", { stats })
  spawner = makeRoutedSpawner(local, makeRouter([{ prefix: project, sandbox: "sbx" }]), () => remote)
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const output = (command: ChildProcess.Command) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(command)
        const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], {
          concurrency: "unbounded",
        })
        return { stdout: stdout.trim(), code: Number(code) }
      }),
    ),
  )

describe("routed spawner", () => {
  test("a process whose cwd is on the Sandbox runs through ssh", async () => {
    stats.reset()
    const result = await output(ChildProcess.make("sh", ["-c", 'echo "$SANDBOX:$(pwd):$GREETING"'], { cwd: project, env: { GREETING: "it's me" }, extendEnv: true }))
    expect(result).toEqual({ stdout: `1:${project}:it's me`, code: 0 })
    expect(stats.snapshot().process.calls).toBe(1)
  })

  test("a process elsewhere runs on the Brain", async () => {
    stats.reset()
    const result = await output(ChildProcess.make("sh", ["-c", 'echo "${SANDBOX:-0}:$(pwd)"'], { cwd: root }))
    expect(result).toEqual({ stdout: `0:${root}`, code: 0 })
    expect(stats.snapshot().process.calls).toBe(0)
  })

  test("git is routed by --git-dir even from a Brain cwd", async () => {
    stats.reset()
    await output(ChildProcess.make("git", ["--git-dir", path.join(project, ".git"), "status"], { cwd: root }))
    expect(stats.snapshot().process.byKey).toMatchObject({ "git status": { calls: 1 } })
  })

  test("exit codes and a missing cwd come back from the Sandbox", async () => {
    expect((await output(ChildProcess.make("sh", ["-c", "exit 3"], { cwd: project }))).code).toBe(3)
    expect((await output(ChildProcess.make("true", [], { cwd: path.join(project, "missing") }))).code).toBe(127)
  })

  test("stdin reaches the remote process", async () => {
    const result = await output(ChildProcess.make("cat", [], { cwd: project, stdin: Stream.make(new TextEncoder().encode("piped in")) }))
    expect(result.stdout).toBe("piped in")
  })
})

test("sweepLine kills an earlier boot's recorded sessions and keeps the current boot's", async () => {
  const dir = `${os.tmpdir()}/oc-sweep-${crypto.randomUUID().slice(0, 6)}`
  await Bun.$`mkdir -p ${dir}`
  // A live process in its own session, recorded by an earlier boot.
  const old = Bun.spawn(["perl", "-e", "use POSIX; POSIX::setsid(); sleep 30"])
  await Bun.sleep(200)
  await Bun.write(`${dir}/oldboot-a`, `${old.pid}\n`)
  await Bun.write(`${dir}/newboot-b`, `${process.pid}\n`)
  const out = await Bun.$`bash -c ${sweepLine("newboot", dir)}`.text()
  expect(out.trim()).toBe("1")
  expect(await old.exited).not.toBe(0)
  expect(await Bun.file(`${dir}/oldboot-a`).exists()).toBe(false)
  expect(await Bun.file(`${dir}/newboot-b`).exists()).toBe(true)
})
