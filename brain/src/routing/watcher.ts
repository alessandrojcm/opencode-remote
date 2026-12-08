import path from "node:path";
import { Effect, Layer, Stream } from "effect";
import { Watcher } from "@opencode/core/filesystem/watcher";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import { SandboxRouter } from "./router.ts";

/**
 * Decorates `Watcher.Service` with routed watches. A watch on a routed path runs on the Sandbox
 * through its file backend's `watchTarget`, so config, `AGENTS.md`, skills, git HEAD and Project
 * plugins reload from the Sandbox. The original `Watcher.node` layer remains underneath as the
 * native fallback for paths owned by the Brain.
 */
export const routedWatcherLayer: Layer.Layer<
  Watcher.Service,
  never,
  Watcher.Service | SandboxRouter | SandboxFileBackend
> = Layer.effect(
  Watcher.Service,
  Effect.gen(function* () {
    const watcher = yield* Watcher.Service;
    const router = yield* SandboxRouter;
    const backend = yield* SandboxFileBackend;

    return Watcher.Service.of({
      subscribe: (input, onReady = Effect.void) =>
        Effect.gen(function* () {
          // Match Watcher's own normalization before selecting a Sandbox or building its target.
          const target = path.resolve(input.path);
          const sandbox = yield* router.sandboxFor(target);

          if (!sandbox) return yield* watcher.subscribe(input, onReady);

          const names = input.type === "entries" ? [...new Set(input.names)].toSorted() : undefined;

          const ignore =
            input.type === "directory" ? [...new Set(input.ignore ?? [])].toSorted() : undefined;

          const changes = backend(sandbox).watchTarget({
            target,
            type: input.type,
            names,
            ignore,
          });

          return changes.pipe(
            Stream.onStart(onReady),
            Stream.catchCause((cause) =>
              Stream.fromEffect(
                Effect.logWarning(`Sandbox watch of ${target} on ${sandbox} failed`, { cause }),
              ).pipe(Stream.drain),
            ),
          );
        }),
    });
  }),
);

/** Decorates `Watcher.node`; `Watcher.Native` and its subscription type are private in OpenCode 2.2.5. */
export const routedWatcherReplacement = Effect.gen(function* () {
  const context = yield* Effect.context<SandboxRouter | SandboxFileBackend>();

  return Watcher.node.replace(
    Watcher.node.mapLayer((layer) =>
      routedWatcherLayer.pipe(Layer.provide(layer), Layer.provide(Layer.succeedContext(context))),
    ),
  );
});
