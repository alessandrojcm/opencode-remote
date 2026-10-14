import { expect, test } from "bun:test"
import os from "node:os"
import { remotePtyInput } from "./pty"

test("a default terminal becomes a login shell on the Sandbox", () => {
  const input = remotePtyInput({ title: "t" }, "/projects/a/b", "sbx")
  expect(input.command).toBe("ssh")
  expect(input.cwd).toBe(os.homedir())
  expect(input.args?.slice(0, 1)).toEqual(["-tt"])
  expect(input.args?.at(-2)).toBe("sbx")
  expect(input.args?.at(-1)).toBe(`export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"; cd -- '/projects/a/b' && exec "\${SHELL:-bash}" -l`)
})

test("an explicit command and env are quoted for the remote shell", () => {
  const input = remotePtyInput({ command: "bash", args: ["-c", "echo it's"], env: { A: "x y" } }, "/projects/a/b", "sbx")
  expect(input.args?.at(-1)).toBe(`export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"; cd -- '/projects/a/b' && exec env A='x y' 'bash' '-c' 'echo it'\\''s'`)
})
