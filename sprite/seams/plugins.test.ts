import { expect, test } from "bun:test"
import { pluginRoots } from "./plugins"
import { makeRouter } from "./route"

const router = makeRouter([{ prefix: "/projects/a/b", sandbox: "sbx" }])
const doc = (path: string | undefined, plugins: unknown[]) => ({ type: "document", path, info: { plugins } }) as any
const dir = (path: string) => ({ type: "directory", path }) as any

test("routed config dirs are mirrored, Brain ones are not", () => {
  expect(pluginRoots([dir("/projects/a/b/.opencode"), dir("/home/sprite/.config/opencode")], "/projects/a/b", router)).toEqual([
    "/projects/a/b/.opencode",
  ])
})

test("configured plugin directories resolve like ConfigPluginSource does", () => {
  const roots = pluginRoots(
    [
      doc("/projects/a/b/opencode.json", ["./tools/plugin", { package: "../b/other" }, "some-npm-plugin", "-./removed"]),
      doc(undefined, ["file:///projects/a/b/x"]),
    ],
    "/projects/a/b",
    router,
  )
  expect(roots).toEqual(["/projects/a/b/tools/plugin", "/projects/a/b/other", "/projects/a/b/x"])
})

test("never mirrors a whole Working copy, and drops roots inside another root", () => {
  const roots = pluginRoots(
    [dir("/projects/a/b/.opencode"), dir("/projects/a/b"), doc("/projects/a/b/.opencode/opencode.json", ["./plugins/p", "../"])],
    "/projects/a/b",
    router,
  )
  expect(roots).toEqual(["/projects/a/b/.opencode"])
})
