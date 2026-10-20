import { Effect, Fiber, FiberSet, Layer, Stream } from "effect";
import { Watcher } from "@opencode/core/filesystem/watcher";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import { SandboxRouter } from "./router.ts";

/**
 * `Watcher.nativeLayer` with routed watches: a watch on a routed path runs on the Sandbox
 * through its file backend's `watchTarget`, so config, `AGENTS.md`, skills, git HEAD and
 * Project plugins reload from the Sandbox. Other watches keep the stock backend. Sandbox
 * watches run in the layer's scope and stop with it.
 */
export const routedWatcherLayer: Layer.Layer<
  Watcher.Native,
  never,
  SandboxRouter | SandboxFileBackend
> = Layer.effect(
  Watcher.Native,
  Effect.gen(function* () {
    const stock = yield* Watcher.Native;
    const router = yield* SandboxRouter;
    const backend = yield* SandboxFileBackend;
    const watches = yield* FiberSet.make();
    const runPromise = yield* FiberSet.runtimePromise(watches)();

    // effect-boundary: OpenCode's Watcher.NativeInterface takes `unsubscribe: () => Promise<void>`
    const subscription = (fiber: Fiber.Fiber<void>, sandbox: string): Watcher.Subscription => ({
      unsubscribe: () => runPromise(Fiber.interrupt(fiber)),
      backend: `sandbox:${sandbox}`,
    });

    return Watcher.Native.of({
      subscribe: (input) =>
        Effect.gen(function* () {
          const sandbox = yield* router.sandboxFor(input.target);

          if (!sandbox) return yield* stock.subscribe(input);

          const changes = backend(sandbox).watchTarget({
            target: input.target,
            type: input.type,
            names: input.names,
            ignore: input.ignore,
          });

          const fiber = yield* Stream.runForEach(changes, (change) =>
            Effect.sync(() => input.publish(change)),
          ).pipe(
            Effect.catch((error) =>
              Effect.logWarning(`Sandbox watch of ${input.target} on ${sandbox} failed`, error),
            ),
            FiberSet.run(watches),
          );

          return subscription(fiber, sandbox);
        }),
    });
  }),
).pipe(Layer.provide(Watcher.nativeLayer));

/** Replaces `Watcher.nativeNode`, the backend under OpenCode's Watcher. */
export const routedWatcherReplacement = Effect.gen(function* () {
  const context = yield* Effect.context<SandboxRouter | SandboxFileBackend>();

  return Watcher.nativeNode.replace(
    routedWatcherLayer.pipe(Layer.provide(Layer.succeedContext(context))),
  );
});
