import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Layer, Predicate } from "effect";
import { Config } from "@opencode/core/config";
import { ConfigPluginSource } from "@opencode/core/config/plugin/source";
import { Location } from "@opencode/core/location";
import type { Entry } from "@opencode/schema/config";
import { SandboxRouter, sandboxIn, type Route } from "../routing/router.ts";
import { BrainPluginGuard, guardOperations } from "../brain-plugins/guard.ts";
import { PluginGuard } from "./guard.ts";
import { PluginMirror } from "./mirror.ts";

function configuredTarget(spec: string, directory: string) {
  if (spec.startsWith("file://")) return fileURLToPath(spec);

  if (spec.startsWith("./") || spec.startsWith("../")) return path.resolve(directory, spec);

  return path.isAbsolute(spec) ? spec : undefined;
}

/**
 * The routed directories a plugin activation needs on the Brain, following
 * ConfigPluginSource's own scan rules: config directories (`.opencode/` and friends, with their
 * `node_modules`) and configured local plugin directories, but never a whole Working copy.
 */
export function pluginRoots(
  entries: readonly Entry[],
  locationDirectory: string,
  routes: readonly Route[],
) {
  const roots = new Set<string>();

  const isPrefix = (target: string) =>
    routes.some((route) => route.prefix === path.posix.resolve(target));

  for (const entry of entries) {
    if (entry.type === "directory") {
      if (path.basename(entry.path).startsWith(".") && sandboxIn(routes, entry.path))
        roots.add(entry.path);

      continue;
    }

    const directory = entry.path ? path.dirname(entry.path) : locationDirectory;

    for (const plugin of entry.info.plugins ?? []) {
      const spec = Predicate.isString(plugin) ? plugin : plugin.package;

      if (spec.startsWith("-")) continue;

      const target = configuredTarget(spec, directory);

      if (target && sandboxIn(routes, target) && !isPrefix(target)) roots.add(target);
    }
  }

  // A configured plugin inside a mirrored config directory is already covered.
  return [...roots].filter(
    (root) => ![...roots].some((other) => other !== root && root.startsWith(`${other}/`)),
  );
}

/**
 * Decorates `ConfigPluginSource.node`. Before the supervisor reads plugin operations (every
 * activation and reload), the Project's plugin-loading directories are mirrored to the Brain,
 * config removes are kept from switching off guarded Brain plugins (`guardOperations`), then
 * every absolute plugin target is scanned for direct host I/O. Discovery itself still
 * reads the Sandbox through the routed FSUtil; only the loader sees the mirror.
 */
export const routedPluginSourceReplacement = Effect.gen(function* () {
  const router = yield* SandboxRouter;
  const mirror = yield* PluginMirror;
  const guard = yield* PluginGuard;
  const brainPlugins = yield* BrainPluginGuard;

  const refreshMirror = (root: string) =>
    mirror
      .refresh(root)
      .pipe(Effect.catch((cause) => Effect.logWarning("plugin mirror failed", { root, cause })));

  // SAFETY: the decoration only reads services the node's own deps provide (Config, Location).
  return ConfigPluginSource.node.replace(
    ConfigPluginSource.node.mapLayer(
      (layer) =>
        Layer.effect(
          ConfigPluginSource.Service,
          Effect.gen(function* () {
            const source = yield* ConfigPluginSource.Service;
            const config = yield* Config.Service;
            const location = yield* Location.Service;

            const refresh = Effect.fn("RoutedPluginSource.refresh")(function* () {
              const roots = pluginRoots(
                yield* config.entries(),
                location.directory,
                yield* router.routes,
              );

              yield* Effect.forEach(roots, refreshMirror, {
                concurrency: "unbounded",
                discard: true,
              });
            });

            const check = (operations: readonly ConfigPluginSource.Operation[]) =>
              Effect.forEach(
                operations,
                (operation) =>
                  operation.type === "add" && path.isAbsolute(operation.target)
                    ? guard.check(operation.target)
                    : Effect.void,
                { discard: true },
              );

            const guarded = Effect.fn("RoutedPluginSource.guarded")(function* (
              operations: readonly ConfigPluginSource.Operation[],
            ) {
              return guardOperations(operations, yield* brainPlugins.guarded);
            });

            return ConfigPluginSource.Service.of({
              ...source,
              operations: () =>
                refresh().pipe(
                  Effect.andThen(source.operations()),
                  Effect.flatMap(guarded),
                  Effect.tap(check),
                ),
            });
          }),
        ).pipe(Layer.provide(layer)) as never,
    ),
  );
});
