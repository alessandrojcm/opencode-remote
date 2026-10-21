import type { ConfigPluginSource } from "@opencode/core/config/plugin/source";
import { Context, Effect, Layer, Ref } from "effect";
import { GUARDED_BRAIN_PLUGINS } from "./host.ts";

type Operation = ConfigPluginSource.Operation;

/** The supervisor's selector rule (`supervisor.ts` `resolve` at the pinned OpenCode release). */
export const selects = (selector: string, id: string) =>
  selector === "*" ||
  (selector.endsWith(".*") ? id.startsWith(selector.slice(0, -1)) : selector === id);

/**
 * Keeps `guarded` plugin IDs on against config removes. The supervisor applies operations in
 * order: a `remove` whose selector matches an ID switches it off, and a later `add` naming a
 * known ID switches it back on. So removes are kept (dropping `-*` would also undo the User's
 * removal of every other plugin) and one `add <id>` per guarded ID a remove matched is
 * appended after all of them. Only registered IDs may be passed: an `add` for an unknown ID
 * would be loaded as a package.
 */
export function guardOperations(
  operations: readonly Operation[],
  guarded: ReadonlySet<string>,
): readonly Operation[] {
  const hit = [...guarded].filter((id) =>
    operations.some((operation) => operation.type === "remove" && selects(operation.target, id)),
  );

  if (hit.length === 0) return operations;

  return [...operations, ...hit.map((id): Operation => ({ type: "add", target: id, options: {} }))];
}

export interface BrainPluginGuardInterface {
  /** Records a registered Brain plugin ID; guarded IDs are protected from then on. */
  readonly registered: (id: string) => Effect.Effect<void>;
  /** The registered IDs config may not remove. */
  readonly guarded: Effect.Effect<ReadonlySet<string>>;
}

/**
 * Which registered Brain plugins config removes cannot switch off. The loader records
 * registrations; the routed `ConfigPluginSource` applies `guardOperations` with `guarded`.
 */
export class BrainPluginGuard extends Context.Service<
  BrainPluginGuard,
  BrainPluginGuardInterface
>()("@remote-opencode/BrainPluginGuard") {
  /** Guards the registered members of `GUARDED_BRAIN_PLUGINS`. */
  static readonly layer = Layer.effect(
    BrainPluginGuard,
    Effect.gen(function* () {
      const ids = yield* Ref.make<ReadonlySet<string>>(new Set());

      return BrainPluginGuard.of({
        registered: (id) =>
          GUARDED_BRAIN_PLUGINS.has(id)
            ? Ref.update(ids, (known) => new Set(known).add(id))
            : Effect.void,
        guarded: Ref.get(ids),
      });
    }),
  );

  /** The debugging escape hatch (`BRAIN_PLUGIN_GUARD=off`): config may remove anything. */
  static readonly layerOff = Layer.succeed(
    BrainPluginGuard,
    BrainPluginGuard.of({ registered: () => Effect.void, guarded: Effect.succeed(new Set()) }),
  );
}
