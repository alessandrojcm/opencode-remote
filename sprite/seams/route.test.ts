import { describe, expect, test } from "bun:test"
import { ChildProcess } from "effect/process"
import { makeRouter } from "./route"

const router = makeRouter([
  { prefix: "/projects/honojs/hono", sandbox: "sbx-hono-2" },
  { prefix: "/home/sprite/spike-xdg-22/data/opencode/snapshot", sandbox: "sbx-hono-2" },
  { prefix: "/projects/acme/app", sandbox: "sbx-acme" },
])

describe("sandboxFor", () => {
  test("routes a prefix and everything under it", () => {
    expect(router.sandboxFor("/projects/honojs/hono")).toBe("sbx-hono-2")
    expect(router.sandboxFor("/projects/honojs/hono/src/index.ts")).toBe("sbx-hono-2")
    expect(router.sandboxFor("/projects/acme/app/.git")).toBe("sbx-acme")
    expect(router.sandboxFor("/home/sprite/spike-xdg-22/data/opencode/snapshot/abc/def/HEAD")).toBe("sbx-hono-2")
  })

  test("leaves siblings, parents and lookalikes on the Brain", () => {
    expect(router.sandboxFor("/projects/honojs")).toBeUndefined()
    expect(router.sandboxFor("/projects")).toBeUndefined()
    expect(router.sandboxFor("/projects/honojs/hono-fork")).toBeUndefined()
    expect(router.sandboxFor("/home/sprite/spike-xdg-22/data/opencode/opencode.db")).toBeUndefined()
    expect(router.sandboxFor("/")).toBeUndefined()
  })

  test("normalises the path before matching", () => {
    expect(router.sandboxFor("/projects/honojs/hono/../hono/src")).toBe("sbx-hono-2")
    expect(router.sandboxFor("/projects/honojs/hono/..")).toBeUndefined()
    expect(router.sandboxFor("/projects/honojs/hono/")).toBe("sbx-hono-2")
  })

  test("ignores relative paths and file URLs it can't place", () => {
    expect(router.sandboxFor("src/index.ts")).toBeUndefined()
    expect(router.sandboxFor("")).toBeUndefined()
  })
})

describe("commandSandbox", () => {
  test("routes by cwd", () => {
    expect(router.commandSandbox(ChildProcess.make("rg", ["--files"], { cwd: "/projects/honojs/hono" }))).toBe("sbx-hono-2")
    expect(router.commandSandbox(ChildProcess.make("rg", ["--files"], { cwd: "/home/sprite" }))).toBeUndefined()
    expect(router.commandSandbox(ChildProcess.make("rg", ["/projects/honojs/hono"]))).toBeUndefined()
  })

  test("routes git by -C, --git-dir and --work-tree, in both spellings", () => {
    expect(router.commandSandbox(ChildProcess.make("git", ["-C", "/projects/honojs/hono", "status"]))).toBe("sbx-hono-2")
    expect(
      router.commandSandbox(
        ChildProcess.make("/usr/bin/git", ["--git-dir", "/home/sprite/spike-xdg-22/data/opencode/snapshot/p/h", "write-tree"]),
      ),
    ).toBe("sbx-hono-2")
    expect(router.commandSandbox(ChildProcess.make("git", ["--work-tree=/projects/acme/app", "add", "."]))).toBe("sbx-acme")
    expect(router.commandSandbox(ChildProcess.make("git", ["status"], { cwd: "/tmp" }))).toBeUndefined()
  })

  test("routes git by GIT_DIR and GIT_WORK_TREE", () => {
    expect(
      router.commandSandbox(ChildProcess.make("git", ["status"], { env: { GIT_DIR: "/projects/honojs/hono/.git" } })),
    ).toBe("sbx-hono-2")
  })

  test("does not read git flags from other programs", () => {
    expect(router.commandSandbox(ChildProcess.make("echo", ["-C", "/projects/honojs/hono"]))).toBeUndefined()
  })

  test("routes a pipeline by its first command", () => {
    const piped = ChildProcess.make("git", ["log"], { cwd: "/projects/honojs/hono" }).pipe(
      ChildProcess.pipeTo(ChildProcess.make("head", ["-1"])),
    )
    expect(router.commandSandbox(piped)).toBe("sbx-hono-2")
  })
})
