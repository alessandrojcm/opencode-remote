import { Context, Effect, Layer, RcMap, Schema } from "effect";
import { SandboxRouter } from "../routing/router.ts";
import { SandboxTransports } from "../routing/transport.ts";

// CONTRACT (ticket 50): shared by slices A (owner, implements the layers) and P (source.ts).

/** A plugin directory refresh that failed or was refused. */
export class PluginMirrorError extends Schema.TaggedError<PluginMirrorError>()(
  "PluginMirrorError",
  { directory: Schema.String, reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

export interface MirrorRefresh {
  /**
   * Makes `directory` on the Brain an exact copy of the same path on its Sandbox. Fails for a
   * path that is not inside a routed prefix, and for a whole Working copy (a routed prefix).
   */
  readonly refresh: (directory: string) => Effect.Effect<void, PluginMirrorError>;
}

/** The Sandbox whose copy of `directory` the Brain may mirror, or a refusal. */
const mirroredSandbox = Effect.fn("PluginMirror.mirroredSandbox")(function* (directory: string) {
  const router = yield* SandboxRouter;
  const sandbox = yield* router.sandboxFor(directory);

  if (!sandbox || (yield* router.isPrefix(directory)))
    return yield* new PluginMirrorError({
      directory,
      reason: `${directory} is not a mirrored plugin directory`,
    });

  return sandbox;
});

/**
 * OpenCode's plugin loader reads real local files (`stat`, `import()`, source digests), and
 * plugins run in the Brain's process anyway. So a Project's plugin-loading directories are
 * copied to the same path on the Brain before each plugin activation. Nothing else of a
 * Working copy is copied: a routed prefix itself is refused.
 */
export class PluginMirror extends Context.Service<PluginMirror, MirrorRefresh>()(
  "@remote-opencode/PluginMirror",
) {
  /** Pulls each directory through its Sandbox's transport. */
  static readonly layer = Layer.effect(
    PluginMirror,
    Effect.gen(function* () {
      const router = yield* SandboxRouter;
      const transports = yield* SandboxTransports;

      // Concurrent refreshes of one directory share a single pull; the entry is dropped once
      // its last waiter has the result, so the next refresh pulls again.
      const pulls = yield* RcMap.make({
        lookup: (directory: string) =>
          mirroredSandbox(directory).pipe(
            Effect.flatMap((sandbox) => transports(sandbox).pull(directory)),
            Effect.catchTag("SandboxSyncError", (error) =>
              Effect.fail(new PluginMirrorError({ directory, reason: error.message })),
            ),
            Effect.provideService(SandboxRouter, router),
          ),
      });

      return PluginMirror.of({
        refresh: (directory) => RcMap.get(pulls, directory).pipe(Effect.scoped),
      });
    }),
  );

  /** For Sandboxes that share the Brain's disk: the same refusals, and nothing to copy. */
  static readonly layerNoop = Layer.effect(
    PluginMirror,
    Effect.gen(function* () {
      const router = yield* SandboxRouter;

      return PluginMirror.of({
        refresh: (directory) =>
          mirroredSandbox(directory).pipe(
            Effect.asVoid,
            Effect.provideService(SandboxRouter, router),
          ),
      });
    }),
  );
}
