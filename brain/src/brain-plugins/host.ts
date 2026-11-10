import type { Plugin } from "@opencode/plugin/effect/plugin";
import type { BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { Context, type Effect, type Scope } from "effect";
import brainPackage from "../../package.json" with { type: "json" };
import type { TaskHoldsInterface } from "../holds/task-holds.ts";
import type { ConfigReposInterface, ConfigRepoKind } from "../config-repos/config-repos.ts";
import type { SecretsInterface } from "../config-repos/secrets.ts";
import type { ConfigRecoveryInterface } from "../config-recovery/checkpoint.ts";
import type { ProjectSecretsInterface } from "../config-repos/project-secrets.ts";
import type { ProjectLifecycleInterface } from "../lifecycle/lifecycle.ts";

/**
 * The pinned OpenCode release whose internal layer nodes the seams replace: the Brain's exact
 * `@opencode/server` pin, inlined at build time (`tooling/check-versions.ts` keeps every
 * `@opencode/*` pin and the installed server on this version).
 */
export const OPENCODE_VERSION = brainPackage.dependencies["@opencode/server"];

/**
 * What a Brain plugin file is built against: the `BrainHost` interface below and the OpenCode
 * release. The loader refuses a file whose `serverVersion` differs, so a plugin built for
 * another server never runs. Bump the leading number when `BrainHostInterface` changes.
 */
export const BRAIN_HOST_VERSION = `7+opencode-${OPENCODE_VERSION}`;

/**
 * Brain plugins whose loss breaks the app, Control plane features included. Config `remove`s
 * cannot switch them off (`guardOperations`). Only registered IDs are guarded, so an absent
 * optional plugin (backup coordination) is never required. `brain.reset-tool` is deliberately
 * not here: the agent-facing Reset tool stays disableable.
 */
export const GUARDED_BRAIN_PLUGINS: ReadonlySet<string> = new Set([
  "brain.task",
  "brain.gateway",
  "brain.config",
  "brain.lifecycle",
  "brain.oauth",
  "brain.secrets",
  "brain.backup",
]);

/** Registered first, so reloading a later Brain plugin never restarts it. */
export const FIRST_BRAIN_PLUGIN = "brain.task";

/**
 * What the server gives Brain plugins beyond the documented plugin API. It lives in the server,
 * so it outlives every plugin instance: state a plugin keeps here (holds) survives its reload.
 */
export interface BrainHostInterface {
  readonly version: string;
  /** The Control plane's RPC Location, booted at startup; only its instances act. */
  readonly brainDirectory: string;
  /** Every Session this process is executing, across Locations (the plugin API has no list). */
  readonly activeSessions: Effect.Effect<ReadonlySet<string>>;
  /** Whether an exact directory may be used as a Sandbox project relay target. */
  readonly authorizeProject: (input: BrainGatewayAuthorizeInput) => Effect.Effect<boolean>;
  readonly configRepos: ConfigReposInterface;
  readonly configRecovery: ConfigRecoveryInterface;
  readonly secrets: SecretsInterface;
  readonly projectSecrets: ProjectSecretsInterface;
  readonly configSyncErrors: Effect.Effect<Readonly<Partial<Record<ConfigRepoKind, string>>>>;
  readonly setConfigSyncError: (kind: ConfigRepoKind, message?: string) => Effect.Effect<void>;
  readonly customizationStatus: Effect.Effect<{
    readonly plugins: readonly {
      readonly id: string;
      readonly status: string;
      readonly error?: string;
    }[];
    readonly error?: string;
  }>;
  /**
   * The shared pause holds every consumer takes instead of calling the Tasks API itself. They
   * survive a plugin reload but not a server restart: each plugin rebuilds its own holds at
   * setup (as `brain.task` does from `activeSessions`), and holds nobody rebuilds expire.
   */
  readonly holds: TaskHoldsInterface;
  /** Projects, their Sandboxes and Blueprint builds; the server owns running builds. */
  readonly lifecycle: ProjectLifecycleInterface;
}

export class BrainHost extends Context.Service<BrainHost, BrainHostInterface>()(
  "@remote-opencode/BrainHost",
) {}

/** A Brain plugin: an ordinary Effect plugin whose setup may also use `BrainHost`. */
export type BrainPlugin = Plugin<Scope.Scope | BrainHost>;

/**
 * A Brain plugin file's exports. It ships beside the server bundle, built separately, so a
 * release can replace it without restarting the server.
 */
export interface BrainPluginModule {
  readonly serverVersion: string;
  readonly default: BrainPlugin;
}
