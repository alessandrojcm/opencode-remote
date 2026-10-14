import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { makeAgentClient, AgentCallError } from "./agent-client"

const AGENT = path.join(import.meta.dir, "dist/fs-agent.js")
let root: string
const client = makeAgentClient({ name: "local", argv: async () => ["node", AGENT] })

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fs-agent-")))
  fs.mkdirSync(path.join(root, "src"))
  fs.writeFileSync(path.join(root, "src/a.ts"), "export const a = 1\n")
  fs.writeFileSync(path.join(root, ".hidden"), "x")
})
afterAll(() => {
  client.close()
  fs.rmSync(root, { recursive: true, force: true })
})

describe("fs agent", () => {
  test("answers ping", async () => {
    const value = (await client.call("ping")) as { pid: number }
    expect(value.pid).toBeGreaterThan(0)
  })

  test("stats, reads and lists", async () => {
    const info = (await client.call("stat", [path.join(root, "src/a.ts")])) as { type: string; size: number }
    expect(info.type).toBe("File")
    expect(info.size).toBe(19)
    const bytes = Buffer.from((await client.call("readFile", [path.join(root, "src/a.ts")])) as string, "base64")
    expect(bytes.toString()).toBe("export const a = 1\n")
    const range = Buffer.from((await client.call("readFile", [path.join(root, "src/a.ts"), { offset: 7, length: 5 }])) as string, "base64")
    expect(range.toString()).toBe("const")
    const entries = await client.call("readDirectoryEntries", [root])
    expect(entries).toContainEqual({ name: "src", type: "directory" })
    expect(entries).toContainEqual({ name: ".hidden", type: "file" })
  })

  test("writes and sees its own write at once", async () => {
    const file = path.join(root, "b.txt")
    await client.call("writeFile", [file, Buffer.from("hello").toString("base64"), {}])
    expect(fs.readFileSync(file, "utf8")).toBe("hello")
    fs.writeFileSync(file, "changed outside")
    const bytes = Buffer.from((await client.call("readFile", [file])) as string, "base64")
    expect(bytes.toString()).toBe("changed outside")
  })

  test("reports errno codes", async () => {
    const error: any = await client.call("stat", [path.join(root, "missing")]).catch((cause) => cause)
    expect(error).toBeInstanceOf(AgentCallError)
    expect(error.code).toBe("ENOENT")
    expect(error.syscall).toBe("stat")
  })

  test("scans like FSUtil's Glob.scan", async () => {
    const found = (await client.call("scan", ["**/*.ts", { cwd: root, absolute: true, dot: true, nodir: true }])) as string[]
    expect(found).toEqual([path.join(root, "src/a.ts")])
  })

  test("runs concurrent calls over one process", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => client.call("realPath", [path.join(root, "src")])))
    expect(new Set(results)).toEqual(new Set([path.join(root, "src")]))
  })

  test("restarts after the process dies", async () => {
    const before = (await client.call("ping")) as { pid: number }
    process.kill(before.pid, "SIGKILL")
    await Bun.sleep(100)
    const after = (await client.call("ping")) as { pid: number }
    expect(after.pid).not.toBe(before.pid)
  })
})
