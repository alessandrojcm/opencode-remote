import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { FilesImpl } from "@opencode/core/environment/index"
import { routedFiles } from "./environment"
import { makeRouter } from "./route"

const recording = (name: string, calls: string[]): FilesImpl => ({
  read: (path) => Effect.sync(() => (calls.push(`${name}.read ${path}`), { info: { type: "file", size: 0, mtimeMs: 0 }, bytes: new Uint8Array() })),
  write: (path) => Effect.sync(() => void calls.push(`${name}.write ${path}`)),
  stat: (path) => Effect.sync(() => (calls.push(`${name}.stat ${path}`), { type: "file" as const, size: 0, mtimeMs: 0 })),
  list: (path) => Effect.sync(() => (calls.push(`${name}.list ${path}`), [])),
  remove: (path) => Effect.sync(() => void calls.push(`${name}.remove ${path}`)),
  move: (from, to) => Effect.sync(() => void calls.push(`${name}.move ${from} ${to}`)),
  mkdir: (path) => Effect.sync(() => void calls.push(`${name}.mkdir ${path}`)),
})

describe("routedFiles", () => {
  const calls: string[] = []
  const files = routedFiles(recording("brain", calls), makeRouter([{ prefix: "/projects/a/b", sandbox: "sbx" }]), (sandbox) =>
    recording(sandbox, calls),
  )

  test("each tool file operation goes where its path lives", async () => {
    calls.length = 0
    await Effect.runPromise(files.read("/projects/a/b/src/x.ts"))
    await Effect.runPromise(files.write("/home/sprite/tool-output/1.txt", new Uint8Array()))
    await Effect.runPromise(files.list("/projects/a/b"))
    await Effect.runPromise(files.stat("/projects/a/c"))
    await Effect.runPromise(files.move("/projects/a/b/x", "/projects/a/b/y"))
    expect(calls).toEqual([
      "sbx.read /projects/a/b/src/x.ts",
      "brain.write /home/sprite/tool-output/1.txt",
      "sbx.list /projects/a/b",
      "brain.stat /projects/a/c",
      "sbx.move /projects/a/b/x /projects/a/b/y",
    ])
  })

  test("a move across the Brain and the Sandbox fails rather than half-happening", async () => {
    calls.length = 0
    const error = await Effect.runPromise(Effect.flip(files.move("/projects/a/b/x", "/tmp/x")))
    expect(error._tag).toBe("Environment.Failed")
    expect(calls).toEqual([])
  })
})
