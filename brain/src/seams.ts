import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Context, Effect, Layer } from "effect";
import type { LayerNode } from "@opencode/util/effect/layer-node";
import type { RoutesFile } from "./config.ts";
import { PluginGuard, type PluginWarnings } from "./plugins/guard.ts";
import { PluginMirror } from "./plugins/mirror.ts";
import { routedPluginSourceReplacement } from "./plugins/source.ts";
import { SandboxFileBackend } from "./files/sandbox-files.ts";
import { routedEnvironmentReplacement } from "./routing/environment.ts";
import { routedProjectReplacement } from "./routing/project.ts";
import { routedPersistentPtyReplacement, routedPtyReplacement } from "./routing/pty.ts";
import { routedFSUtilReplacement } from "./routing/routed-fs.ts";
import { ProjectRouteStore, SandboxRouter, type Router } from "./routing/router.ts";
import { SandboxModuleLive } from "./routing/sandbox-backend.ts";
import {
  BrainSpawner,
  RoutedSpawner,
  routedSpawnerReplacement,
  SandboxSpawners,
} from "./routing/spawner.ts";
import { BrainProcess, SandboxTransports } from "./routing/transport.ts";
import { routedWatcherReplacement } from "./routing/watcher.ts";

export interface SeamOptions {
  readonly routes: RoutesFile;
  readonly dataDirectory: string;
  readonly stateDirectory: string;
  /** The Sandbox file backend; production uses `agentFileBackend`. */
  readonly files: Layer.Layer<SandboxFileBackend, never, SandboxTransports>;
}

export interface RoutedSeams {
  readonly router: Router;
  readonly guard: PluginWarnings;
  /** The OpenCode layer-node replacements for `createRoutes`. */
  readonly replacements: LayerNode.Replacements;
}

/** Every routed host seam for one Brain process. */
export class Seams extends Context.Service<Seams, RoutedSeams>()("@remote-opencode/Seams") {
  static readonly layer = (options: SeamOptions) => {
    const sandboxes = options.routes.sandboxes ?? {};

    // "none": the Sandboxes share the Brain's disk (a local fixture), so plugin directories are
    // already where the loader reads them.
    const mirror =
      options.routes.pluginMirror === "none" ? PluginMirror.layerNoop : PluginMirror.layer;

    // Shared once by every seam: one boot ID for transports and spawners, one Brain disk.
    const platform = Layer.mergeAll(BrainSpawner.layer, BrainProcess.layer, NodeFileSystem.layer);

    const base = Layer.mergeAll(
      SandboxTransports.layer((sandbox) => sandboxes[sandbox]?.ssh),
      SandboxRouter.layer({
        routes: options.routes.routes,
        dataDirectory: options.dataDirectory,
      }).pipe(
        Layer.provide(
          ProjectRouteStore.layer(
            path.join(options.stateDirectory, "remote-opencode", "project-routes.json"),
          ),
        ),
      ),
      PluginGuard.layer,
    ).pipe(Layer.provideMerge(platform));

    const services = Layer.mergeAll(RoutedSpawner.layer, SandboxModuleLive, mirror).pipe(
      Layer.provideMerge(SandboxSpawners.layer),
      Layer.provideMerge(options.files),
      Layer.provideMerge(base),
    );

    return Layer.effect(
      Seams,
      Effect.gen(function* () {
        return Seams.of({
          router: yield* SandboxRouter,
          guard: yield* PluginGuard,
          replacements: [
            yield* routedSpawnerReplacement,
            yield* routedFSUtilReplacement,
            yield* routedEnvironmentReplacement,
            yield* routedWatcherReplacement,
            yield* routedProjectReplacement,
            yield* routedPtyReplacement,
            yield* routedPersistentPtyReplacement,
            yield* routedPluginSourceReplacement,
          ],
        });
      }),
    ).pipe(Layer.provide(services));
  };
}
