import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SdkPlugins } from "@opencode/core/plugin/sdk";
import { Plugin } from "@opencode/plugin/effect";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Predicate,
  Ref,
  Result,
  Schema,
  Semaphore,
} from "effect";
import { BrainPluginGuard } from "./guard.ts";
import { BRAIN_HOST_VERSION, BrainHost, FIRST_BRAIN_PLUGIN, type BrainPlugin } from "./host.ts";

/** What one reload did with one plugin file. */
export type LoadOutcome =
  | { readonly file: string; readonly status: "registered" | "unchanged"; readonly id: string }
  | { readonly file: string; readonly status: "refused"; readonly error: string };

export interface LoadedPlugin {
  readonly id: string;
  readonly file: string;
  /** Content hash of the file version that is registered. */
  readonly hash: string;
}

export interface BrainPluginsInterface {
  /**
   * Imports every plugin file in the directory and registers each new or changed one, the
   * first Brain plugin before the rest. A file that fails to import, targets another server
   * version or exports no Brain plugin is refused, and whatever version of it was registered
   * keeps running. An unchanged file is not registered again (that would restart it and every
   * plugin after it in every Location).
   */
  readonly reload: Effect.Effect<readonly LoadOutcome[]>;
  readonly loaded: Effect.Effect<readonly LoadedPlugin[]>;
}

interface Candidate {
  readonly file: string;
  readonly hash: string;
  readonly plugin: BrainPlugin;
}

interface Unchanged {
  readonly unchanged: LoadedPlugin;
}

class Refused extends Schema.TaggedError<Refused>()("Refused", { reason: Schema.String }) {}

const noFiles: readonly string[] = [];

const PLUGIN_FILE = /^[a-z0-9][a-z0-9-]*\.(?:mjs|js|ts)$/;

/**
 * Where the Brain plugin files are: `brain-plugins/` beside the emitted server
 * (`dist/index.mjs`), or this module's `plugins/` when running from source.
 */
export const findPluginDirectory = Effect.fn("BrainPlugins.findPluginDirectory")(function* () {
  const fs = yield* FileSystem.FileSystem;

  const candidates = [
    new URL("./brain-plugins/", import.meta.url),
    new URL("./plugins/", import.meta.url),
  ].map((url) => fileURLToPath(url));

  for (const candidate of candidates) if (yield* fs.exists(candidate)) return candidate;

  return candidates[0] ?? "";
});

/** A function is all a module can show of a setup; its types are the plugin's contract. */
const isSetup = (value: unknown): value is BrainPlugin["effect"] => Predicate.isFunction(value);

/** What a Brain plugin file must export, checked when it is imported. */
const PluginExports = Schema.Struct({
  serverVersion: Schema.optional(Schema.String),
  default: Schema.optional(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^brain\./)),
      effect: Schema.declare(isSetup),
    }),
  ),
});

const checked = Effect.fn("BrainPlugins.checked")(function* (module: typeof PluginExports.Type) {
  if (module.serverVersion !== BRAIN_HOST_VERSION)
    return yield* new Refused({
      reason: `built for server ${module.serverVersion ?? "(none)"}, this is ${BRAIN_HOST_VERSION}`,
    });

  if (!module.default)
    return yield* new Refused({ reason: "no default Brain plugin export (id brain.*)" });

  const plugin: BrainPlugin = { id: module.default.id, effect: module.default.effect };

  return plugin;
});

/** Loads and registers the Brain plugins (`SdkPlugins.register`), giving each the `BrainHost`. */
export class BrainPlugins extends Context.Service<BrainPlugins, BrainPluginsInterface>()(
  "@remote-opencode/BrainPlugins",
) {
  /** Loads `directory`'s plugin files once when built; `reload` loads them again. */
  static readonly layer = (directory: string) =>
    Layer.effect(
      BrainPlugins,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const sdk = yield* SdkPlugins.Service;
        const host = yield* BrainHost;
        const guard = yield* BrainPluginGuard;
        const loaded = yield* Ref.make<Readonly<Record<string, LoadedPlugin>>>({});
        const lock = yield* Semaphore.make(1);

        /** The registered form: the plugin's setup with the host provided. */
        const hosted = (plugin: BrainPlugin) =>
          Plugin.define({
            id: plugin.id,
            effect: (context) =>
              plugin.effect(context).pipe(Effect.provideService(BrainHost, host)),
          });

        const importFile = Effect.fn("BrainPlugins.import")(function* (file: string, hash: string) {
          // The hash in the query makes Node evaluate each new version; the same one is cached.
          const url = `${pathToFileURL(file).href}?v=${hash}`;

          const module = yield* Effect.tryPromise(() => import(url)).pipe(
            Effect.mapError(
              (cause) =>
                new Refused({
                  reason: `import failed: ${cause.cause instanceof Error ? cause.cause.message : String(cause.cause)}`,
                }),
            ),
          );

          const exports = yield* Schema.decodeUnknownEffect(PluginExports)(module).pipe(
            Effect.mapError(
              () => new Refused({ reason: "no default Brain plugin export (id brain.*)" }),
            ),
          );

          return yield* checked(exports);
        });

        const reload = lock
          .withPermits(1)(
            Effect.gen(function* () {
              const names = yield* fs.readDirectory(directory).pipe(
                Effect.map((entries) => entries.filter((name) => PLUGIN_FILE.test(name)).sort()),
                Effect.catch((error) =>
                  Effect.logError("Brain plugin directory unreadable", {
                    directory,
                    error: error.message,
                  }).pipe(Effect.as(noFiles)),
                ),
              );

              const current = yield* Ref.get(loaded);
              const outcomes: LoadOutcome[] = [];
              const changed: Candidate[] = [];

              for (const name of names) {
                const file = path.join(directory, name);

                const result = yield* fs.readFile(file).pipe(
                  Effect.mapError(
                    (error) => new Refused({ reason: `unreadable: ${error.message}` }),
                  ),
                  Effect.map((source) =>
                    createHash("sha256").update(source).digest("hex").slice(0, 16),
                  ),
                  Effect.flatMap((hash): Effect.Effect<Candidate | Unchanged, Refused> => {
                    const same = Object.values(current).find(
                      (plugin) => plugin.file === file && plugin.hash === hash,
                    );

                    return same
                      ? Effect.succeed({ unchanged: same })
                      : importFile(file, hash).pipe(
                          Effect.map((plugin) => ({ file, hash, plugin })),
                        );
                  }),
                  Effect.result,
                );

                if (Result.isFailure(result)) {
                  outcomes.push({ file, status: "refused", error: result.failure.reason });
                  continue;
                }

                const value = result.success;

                if ("unchanged" in value) {
                  outcomes.push({ file, status: "unchanged", id: value.unchanged.id });
                  continue;
                }

                const owner = Object.values(current).find(
                  (plugin) => plugin.id === value.plugin.id,
                );

                const duplicate =
                  (owner && owner.file !== file) ||
                  changed.some((other) => other.plugin.id === value.plugin.id);

                if (duplicate) {
                  outcomes.push({
                    file,
                    status: "refused",
                    error: `${value.plugin.id} is already loaded from another file`,
                  });
                  continue;
                }

                changed.push(value);
              }

              // The first Brain plugin keeps its place ahead of every other registration.
              changed.sort(
                (a, b) =>
                  Number(b.plugin.id === FIRST_BRAIN_PLUGIN) -
                  Number(a.plugin.id === FIRST_BRAIN_PLUGIN),
              );

              for (const { file, hash, plugin } of changed) {
                yield* sdk.register(hosted(plugin));
                yield* guard.registered(plugin.id);
                yield* Ref.update(loaded, (known) => ({
                  ...known,
                  [plugin.id]: { id: plugin.id, file, hash },
                }));
                outcomes.push({ file, status: "registered", id: plugin.id });
              }

              for (const outcome of outcomes)
                if (outcome.status === "refused")
                  yield* Effect.logWarning(
                    "Brain plugin refused; any registered version keeps running",
                    outcome,
                  );
                else if (outcome.status === "registered")
                  yield* Effect.logInfo("Brain plugin registered", outcome);

              return outcomes;
            }),
          )
          .pipe(Effect.withSpan("BrainPlugins.reload"));

        yield* reload;

        return BrainPlugins.of({
          reload,
          loaded: Ref.get(loaded).pipe(Effect.map((known) => Object.values(known))),
        });
      }),
    );
}
