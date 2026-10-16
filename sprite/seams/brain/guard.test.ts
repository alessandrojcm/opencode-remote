import { expect, test } from "bun:test"
import { guardOperations } from "./guard"

const guarded = ["brain.task", "brain.probe"]
const remove = (target: string) => ({ type: "remove" as const, target })
const add = (target: string) => ({ type: "add" as const, target, options: {} })

test("leaves operations alone when no remove matches a guarded ID", () => {
  const ops = [add("/x/plugin.ts"), remove("other"), remove("brain.reset-tool")]
  expect(guardOperations(ops, guarded)).toBe(ops)
})

test("re-enables guarded IDs after -*, keeping the remove for everything else", () => {
  expect(guardOperations([remove("*")], guarded)).toEqual([remove("*"), add("brain.task"), add("brain.probe")])
})

test("matches exact IDs and prefix selectors", () => {
  expect(guardOperations([remove("brain.probe")], guarded)).toEqual([remove("brain.probe"), add("brain.probe")])
  expect(guardOperations([remove("brain.*")], guarded)).toEqual([remove("brain.*"), add("brain.task"), add("brain.probe")])
  expect(guardOperations([remove("brain.pro")], guarded)).toEqual([remove("brain.pro")])
})
