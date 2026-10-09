// THROWAWAY SPIKE: an agent-written `@opencode/plugin/effect` plugin for
// "Effect plugins in the Facet Brain". It reports its lifecycle to the
// supervisor (through the facet's `globalOutbound`), so finalizers that run
// while the facet is going away are still observable.
import { Effect, Schedule, Schema, Scope } from "effect";
import { Plugin } from "@opencode/plugin/effect";

const REVISION = "effect-v1";

// The facet instance this plugin generation belongs to; the global is reset by every new facet.
let facet = "unknown";

const report = (kind, detail) =>
  Effect.tryPromise(() =>
    fetch("https://fake-model.internal/plugin-event", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: REVISION, kind, detail: { facet, ...detail } }),
    }),
  ).pipe(Effect.ignore);

export default Plugin.define({
  id: "agent-native-plugin",
  effect: (ctx) =>
    Effect.gen(function* () {
      facet = String(globalThis.__brainIsolateMarker).slice(0, 8);
      // A host service looked up through the plugin's `effect` import.
      const scope = yield* Scope.Scope;
      yield* Effect.acquireRelease(report("acquire"), (_, exit) => report("release", { exit: exit._tag }));
      yield* Effect.addFinalizer((exit) => report("finalizer", { exit: exit._tag }));
      // A background fiber owned by the plugin scope.
      yield* Effect.forkScoped(
        report("tick").pipe(
          Effect.repeat(Schedule.spaced("3 seconds")),
          Effect.onInterrupt(() => report("ticker-interrupted")),
        ),
      );
      yield* ctx.tool.transform((editor) => {
        editor.add({
          name: "effect_probe_tool",
          description: `Sleeps for ms milliseconds (revision ${REVISION}).`,
          // An Effect Schema built by the plugin's `effect`, decoded by OpenCode's.
          input: Schema.Struct({ ms: Schema.Number }),
          options: { codemode: false },
          execute: (input) =>
            report("tool-start", input).pipe(
              Effect.andThen(Effect.sleep(input.ms)),
              Effect.andThen(report("tool-done")),
              Effect.as({ content: `slept ${input.ms} ms` }),
              Effect.onInterrupt(() => report("tool-interrupted")),
            ),
        });
      });
      const listed = ctx.tool.list();
      const tools = yield* listed;
      const hostModules = globalThis.__opencodeRuntimeModules;
      const probe = {
        revision: REVISION,
        setupAt: new Date().toISOString(),
        isolateMarker: globalThis.__brainIsolateMarker,
        tools: tools.map((tool) => tool.id).filter((id) => id.includes("probe")),
        hookRegistered: false,
        effectIsHost: hostModules?.["effect"]?.Effect === Effect,
        schemaIsHost: hostModules?.["effect"]?.Schema === Schema,
        hostEffectRecognised: Effect.isEffect(listed),
        scopeType: typeof scope?.close === "function" || typeof scope?.fork === "function" ? "scope" : typeof scope,
      };
      globalThis.__agentPluginProbe = probe;
      yield* report("setup", probe);
    }),
});
