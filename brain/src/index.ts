import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { Effect, FiberSet } from "effect";
import { brainConfig } from "./config.ts";
import { startBrain } from "./server.ts";

/** Calls `listener` on each SIGHUP until the returned function removes it. */
// effect-boundary: Node delivers signals only to `process` listeners.
function onHangup(listener: () => void) {
  process.on("SIGHUP", listener);

  return () => void process.off("SIGHUP", listener);
}

if (import.meta.main) {
  NodeRuntime.runMain(
    Effect.gen(function* () {
      const config = yield* brainConfig.pipe(Effect.provide(NodeFileSystem.layer));
      const { url, plugins } = yield* startBrain(config);

      // SIGHUP reloads the Brain plugin files (a release replaced them) without a restart.
      const run = yield* FiberSet.makeRuntime<never>();

      yield* Effect.acquireRelease(
        Effect.sync(() =>
          onHangup(() => {
            run(
              Effect.logInfo("SIGHUP: reloading Brain plugins").pipe(
                Effect.andThen(plugins.reload),
              ),
            );
          }),
        ),
        (off) => Effect.sync(off),
      );

      yield* Effect.log(`Brain listening at ${url}`);

      return yield* Effect.never;
    }).pipe(Effect.scoped),
  );
}
