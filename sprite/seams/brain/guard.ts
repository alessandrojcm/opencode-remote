/**
 * THROWAWAY SPIKE (ticket 24): keeps guarded Brain plugins on against config `remove`s.
 *
 * The supervisor applies plugin operations in order (`supervisor.ts` `resolve`): a
 * `remove` whose selector (`*`, `<id>`, `<prefix>.*`) matches a plugin ID drops it,
 * and an `add` whose target matches an already-known plugin ID turns it back on.
 * So the guard doesn't drop removes (dropping `-*` would also undo the User's
 * removal of every other plugin): it appends one `add <id>` per guarded ID that a
 * remove matched, after every config operation, so the guarded ID ends up enabled.
 */
import type { ConfigPluginSource } from "@opencode/core/config/plugin/source"

type Operation = ConfigPluginSource.Operation

/** The supervisor's selector rule, copied from `supervisor.ts` `resolve`. */
export const matches = (selector: string, target: string) =>
  selector === "*" || (selector.endsWith(".*") ? target.startsWith(selector.slice(0, -1)) : selector === target)

export function guardOperations(operations: readonly Operation[], guarded: readonly string[]): readonly Operation[] {
  const hit = guarded.filter((id) => operations.some((op) => op.type === "remove" && matches(op.target, id)))
  if (hit.length === 0) return operations
  return [...operations, ...hit.map((id): Operation => ({ type: "add", target: id, options: {} }))]
}
