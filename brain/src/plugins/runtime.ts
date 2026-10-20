// effect-boundary: Node's `registerHooks` resolve hooks are synchronous and throw; the hook below is the adapter.
import { registerHooks, type ResolveHookSync } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, FileSystem } from "effect";
import { moduleURL } from "../sandbox-module.ts";

export const SANDBOX_MODULE = "@remote-opencode/sandbox";

const HOST_PACKAGES = ["effect", "@opencode/plugin"];

function hostPackage(specifier: string) {
  return HOST_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

function within(root: string, file: string) {
  return file === root || file.startsWith(`${root}${path.sep}`);
}

function packageRoot(file: string) {
  const parts = file.split(path.sep);
  const index = parts.lastIndexOf("node_modules");

  return index === -1 ? undefined : parts.slice(0, index + 1).join(path.sep);
}

/** The Brain package directory: the nearest package.json above this module, in src or dist. */
const brainRoot = Effect.fn("PluginRuntime.brainRoot")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;

  for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
    if (yield* fs.exists(path.join(directory, "package.json")))
      return yield* fs.realPath(directory);

    if (path.dirname(directory) === directory) return yield* fs.realPath(path.dirname(file));
  }
});

/**
 * Resolves plugin imports from outside `roots` (the Brain's install and its package store):
 * `@remote-opencode/sandbox` to the routed module, and the host packages from the Brain.
 */
// effect-boundary: Node's `registerHooks` resolve hooks are synchronous and throw.
function resolveHook(roots: readonly string[]): ResolveHookSync {
  return (specifier, context, nextResolve) => {
    if (!context.parentURL?.startsWith("file:")) return nextResolve(specifier, context);

    const parent = fileURLToPath(context.parentURL);

    if (roots.some((root) => within(root, parent))) return nextResolve(specifier, context);

    if (specifier === SANDBOX_MODULE) return { url: moduleURL, shortCircuit: true };

    if (hostPackage(specifier))
      return nextResolve(specifier, { ...context, parentURL: import.meta.url });

    return nextResolve(specifier, context);
  };
}

let installed = false;

/**
 * Node's counterpart of OpenCode's Bun-only `ensurePluginRuntime()`. Plugins loaded from outside
 * the Brain's install (global config, Brain plugins and mirrored Project `.opencode/`
 * directories) get the host's `effect` and `@opencode/plugin`, so they share the server's
 * runtime, and `@remote-opencode/sandbox` resolves to the routed module instead of any
 * installed local copy. Installs the hook once per process; later runs do nothing.
 */
export const ensureNodePluginRuntime = Effect.gen(function* () {
  if (installed) return;

  const fs = yield* FileSystem.FileSystem;
  const host = yield* brainRoot(fileURLToPath(import.meta.url));
  const effect = yield* Effect.try(() => fileURLToPath(import.meta.resolve("effect")));
  const store = packageRoot(yield* fs.realPath(effect));
  const roots = [host, ...(store ? [store] : [])];

  if (installed) return;

  installed = true;
  registerHooks({ resolve: resolveHook(roots) });
}).pipe(Effect.withSpan("PluginRuntime.ensure"));
