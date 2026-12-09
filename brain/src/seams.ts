import path from "node:path";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { Context, Effect, type FileSystem, Layer } from "effect";
import type { LayerNode } from "@opencode/util/effect/layer-node";
import type { RoutesFile } from "./config.ts";
import { BrainPluginGuard, type BrainPluginGuardInterface } from "./brain-plugins/guard.ts";
import { PluginGuard, type PluginWarnings } from "./plugins/guard.ts";
import { PluginMirror } from "./plugins/mirror.ts";
import { routedPluginSourceReplacement } from "./plugins/source.ts";
import { SandboxFileBackend, type SandboxFiles } from "./files/sandbox-files.ts";
import { realtimeFlockReplacement } from "./flock.ts";
import { SandboxFsAgent, type SandboxFsAgentInterface } from "./files/sandbox-fs-agent.ts";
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
  SandboxSweepError,
  sweepEarlierBoots,
} from "./routing/spawner.ts";
import { BrainProcess, SandboxTransports, type SandboxTransport } from "./routing/transport.ts";
import { ProjectSecrets, type ProjectSecretsInterface } from "./config-repos/project-secrets.ts";
import { ConfigRepoLock } from "./config-repos/config-repos.ts";
import { FnoxAge } from "./config-repos/fnox-age.ts";
import { routedWatcherReplacement } from "./routing/watcher.ts";

export interface SeamOptions {
  readonly routes: RoutesFile;
  readonly dataDirectory: string;
  readonly stateDirectory: string;
  /** The Sandbox file backend and fs agent; production uses `agentFileBackend` on `SandboxFsAgent`. */
  readonly files: Layer.Layer<SandboxFileBackend | SandboxFsAgent, never, SandboxTransports>;
  /**
   * How the Brain reaches each Sandbox (`spriteTransports` in production, chosen by config). It
   * gets the shared spawner, boot ID and Brain disk.
   */
  readonly transports: Layer.Layer<
    SandboxTransports,
    never,
    BrainSpawner | BrainProcess | FileSystem.FileSystem
  >;
  /** Whether config removes may switch off guarded Brain plugins (the debugging escape hatch). */
  readonly brainPluginGuard?: "on" | "off";
}

export interface RoutedSeams {
  readonly projectSecrets: ProjectSecretsInterface;
  readonly router: Router;
  /** The same transports, files and fs agent every seam uses, for Project lifecycle work. */
  readonly transports: (sandbox: string) => SandboxTransport;
  readonly files: (sandbox: string) => SandboxFiles;
  readonly fsAgent: SandboxFsAgentInterface;
  readonly guard: PluginWarnings;
  /** Shared with the Brain plugin loader, which records what it registers. */
  readonly brainPlugins: BrainPluginGuardInterface;
  /**
   * Stops what earlier Brain boots left running on every configured Sandbox
   * (`sweepEarlierBoots`); a Sandbox that cannot be swept is logged, not fatal.
   */
  readonly sweepSandboxes: Effect.Effect<void>;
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
      options.transports,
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
      options.brainPluginGuard === "off" ? BrainPluginGuard.layerOff : BrainPluginGuard.layer,
    ).pipe(Layer.provideMerge(platform));

    const services = Layer.mergeAll(RoutedSpawner.layer, SandboxModuleLive, mirror).pipe(
      Layer.provideMerge(SandboxSpawners.layer),
      Layer.provideMerge(options.files),
      Layer.provideMerge(base),
    );

    const projectSecrets = ProjectSecrets.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ConfigRepoLock.layer,
          FnoxAge.layer("fnox").pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
      Layer.provideMerge(services),
    );

    return Layer.effect(
      Seams,
      Effect.gen(function* () {
        const sweepContext = yield* Effect.context<SandboxTransports | BrainProcess>();

        const names = [
          ...new Set([
            ...Object.keys(sandboxes),
            ...options.routes.routes.map((route) => route.sandbox),
          ]),
        ];

        const sweepSandboxes = Effect.forEach(
          names,
          (sandbox) =>
            sweepEarlierBoots(sandbox).pipe(
              Effect.timeoutOrElse({
                duration: "1 minute",
                orElse: () =>
                  Effect.fail(
                    new SandboxSweepError({ sandbox, detail: "timed out after 1 minute" }),
                  ),
              }),
              Effect.tap((killed) =>
                Effect.logInfo("swept earlier boots' Sandbox processes", { sandbox, killed }),
              ),
              Effect.catch((error) =>
                Effect.logWarning(
                  "could not sweep a Sandbox; commands an earlier boot left there may still run",
                  { sandbox, error: error.message },
                ),
              ),
              Effect.provide(sweepContext),
            ),
          { concurrency: "unbounded", discard: true },
        );

        return Seams.of({
          projectSecrets: yield* ProjectSecrets,
          transports: yield* SandboxTransports,
          files: yield* SandboxFileBackend,
          fsAgent: yield* SandboxFsAgent,
          sweepSandboxes,
          router: yield* SandboxRouter,
          guard: yield* PluginGuard,
          brainPlugins: yield* BrainPluginGuard,
          replacements: [
            yield* routedSpawnerReplacement,
            yield* routedFSUtilReplacement,
            yield* routedEnvironmentReplacement,
            yield* routedWatcherReplacement,
            yield* routedProjectReplacement,
            yield* routedPtyReplacement,
            yield* routedPersistentPtyReplacement,
            yield* routedPluginSourceReplacement,
            realtimeFlockReplacement,
          ],
        });
      }),
    ).pipe(Layer.provide(projectSecrets));
  };
}
