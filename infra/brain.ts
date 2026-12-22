import path from "node:path";
import { BaseImage, privateSpriteOrigin, SandboxNetwork } from "@remote-opencode/contracts";
import { SpritesSdk, type SpriteInfo } from "@remote-opencode/sprites";
import { Action } from "alchemy/Action";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Random } from "alchemy/Random";
import { Resource } from "alchemy/Resource";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  agentsHead,
  agentsRepository,
  trySyncAgentsConfig,
  type AgentsSync,
} from "../tooling/deploy/agents-config.ts";
import {
  activeRuntime,
  deployRuntime,
  hostSetupDigest,
  hostVersions,
  rollbackRuntime,
  run,
  runtimeDigest,
  settings,
  setupBrainHost,
  tryPrepareTemplate,
  verify,
  type Command,
  type TemplatePreparation,
  type HostVersions,
  type Rollback,
} from "../tooling/deploy/bootstrap.ts";
import {
  brainHealth,
  brainMint,
  inspectWithPlatform,
  pinnedImage,
  relayMint,
  setup,
  verifyRelay,
  tokenStatusWithPlatform,
  type Inspect,
  type TokenStatus,
  type Settings as TokenSettings,
} from "../tooling/sprites-tokens.ts";

/**
 * The Fly organization the deployment lives in: the personal org. Fly shows it as `personal`, but
 * its apps report the slug `alessandro-cuppari`, which Alchemy compares against; `personal` there
 * makes every deploy replace the relay App.
 */
export const ORGANIZATION = "alessandro-cuppari";

/** The Brain Sprite. Project Sandboxes are the Brain's own (`sbx-` names), not this stack's. */
export const BRAIN = "brain-main";

/**
 * Sprites child tokens live this long, and are replaced once this close to expiry. The margin is
 * well over the longest gap between the monthly scheduled deploys (31 days, plus GitHub's delays).
 */
const TOKEN_TTL_DAYS = 90;
export const TOKEN_RENEW_DAYS = 45;

const repositoryRoot = path.resolve(import.meta.dirname, "..");

export class BrainDeployError extends Schema.TaggedError<BrainDeployError>()("BrainDeployError", {
  message: Schema.String,
}) {}

const deployFailure = (message: string) => (cause: unknown) =>
  new BrainDeployError({
    message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

// ── Sprite ─────────────────────────────────────────────────────────────────

export interface SpriteProps {
  readonly name: string;
  readonly label: string;
}

export interface SpriteAttributes {
  readonly name: string;
  /** Changes when the Sprite is recreated, so its setup runs again. */
  readonly id: string;
  /** Its private URL, `https://<name>-<org>.sprites.app`. */
  readonly origin: string;
  readonly image: string | undefined;
}

/** A labelled Sprite created from the pinned base image (`BaseImage`) with the root token. */
export type Sprite = Resource<"RemoteOpenCode.Sprite", SpriteProps, SpriteAttributes>;

export const Sprite = Resource<Sprite>("RemoteOpenCode.Sprite");

const spriteAttributes = (info: SpriteInfo) =>
  Effect.gen(function* () {
    const origin = info.url === undefined ? undefined : privateSpriteOrigin(info.url);

    if (!info.id || !origin)
      return yield* new BrainDeployError({ message: `${info.name} has no id or private URL` });

    return {
      name: info.name,
      id: info.id,
      origin: origin.origin,
      image: info.image,
    } satisfies SpriteAttributes;
  });

export const SpriteProvider = () =>
  Provider.effect(
    Sprite,
    Effect.gen(function* () {
      const sdk = yield* SpritesSdk;
      const find = (name: string) => sdk.get(name).pipe(Effect.option);

      return {
        stables: ["name", "id", "origin"],
        diff: ({ olds, news }) =>
          Effect.sync(() => {
            if (!isResolved(news) || olds === undefined) return undefined;

            if (olds.name !== news.name) return { action: "replace" } as const;

            if (olds.label !== news.label) return { action: "update" } as const;

            return undefined;
          }),
        read: Effect.fn(function* ({ olds, output }) {
          const name = output?.name ?? olds?.name;

          if (name === undefined) return undefined;

          const found = yield* find(name);

          if (Option.isNone(found)) return undefined;

          const attributes = yield* spriteAttributes(found.value);

          // Same name, another Sprite: one this stack did not create.
          return output?.id === attributes.id ? attributes : Unowned(attributes);
        }),
        reconcile: Effect.fn(function* ({ news }) {
          const found = yield* find(news.name);

          const info = Option.isSome(found)
            ? found.value
            : yield* sdk.create(news.name, [news.label], pinnedImage(BaseImage));

          if (!info.labels.includes(news.label))
            yield* sdk.setLabels(news.name, [...info.labels, news.label]);

          return yield* spriteAttributes(info);
        }),
        delete: Effect.fn(function* ({ output }) {
          const found = yield* find(output.name);

          if (Option.isSome(found) && found.value.id === output.id) yield* sdk.destroy(output.name);
        }),
      };
    }),
  );

// ── Sprites child tokens ───────────────────────────────────────────────────

export interface SpriteTokenProps {
  /** `brain`: every Sandbox action on `sbx-` names. `relay`: `proxy` on the Brain only. */
  readonly purpose: "brain" | "relay";
  readonly brain: string;
}

export interface SpriteTokenAttributes {
  readonly id: string | null;
  readonly token: Redacted.Redacted<string>;
  readonly expiresAt: string | null;
}

/**
 * A child of the root token. It is replaced (a new token minted, the old one revoked once nothing
 * uses it) when its purpose or Brain changes, it is within `TOKEN_RENEW_DAYS` of expiry, or the
 * platform refuses it (its parent root token was replaced), so the monthly scheduled deploy keeps
 * both tokens valid.
 */
export type SpriteToken = Resource<
  "RemoteOpenCode.SpriteToken",
  SpriteTokenProps,
  SpriteTokenAttributes
>;

export const SpriteToken = Resource<SpriteToken>("RemoteOpenCode.SpriteToken");

/** The admin tool's settings for `brain`, with this stack's TTL. */
export const tokenSettings = (brain: string): TokenSettings => ({
  brain,
  sandboxPrefix: "sbx-",
  template: SandboxNetwork.template,
  grant: SandboxNetwork.grant,
  brainLabel: SandboxNetwork.brainLabel,
  sandboxLabel: SandboxNetwork.sandboxLabel,
  brainMaxSprites: 1000,
  ttlDays: TOKEN_TTL_DAYS,
  healthPath: "/healthz",
});

/** Whether a token expiring at `expiresAt` is due for replacement at `now`. */
export const tokenDue = (expiresAt: string | null, now: number) =>
  expiresAt === null || Date.parse(expiresAt) - now < TOKEN_RENEW_DAYS * 24 * 60 * 60 * 1000;

/**
 * `inspect` is `tokens/self` as a token, used to check a freshly minted one; `status` tells a
 * refused token from an unanswered check. Tests pass in-memory ones.
 */
export const SpriteTokenProvider = (
  inspect: Inspect = inspectWithPlatform,
  status: TokenStatus = tokenStatusWithPlatform,
) =>
  Provider.effect(
    SpriteToken,
    Effect.gen(function* () {
      const sdk = yield* SpritesSdk;

      return {
        stables: ["id", "token", "expiresAt"],
        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!isResolved(news) || olds === undefined) return undefined;

          if (olds.purpose !== news.purpose || olds.brain !== news.brain)
            return { action: "replace" } as const;

          if (output === undefined) return undefined;

          if (tokenDue(output.expiresAt, yield* Clock.currentTimeMillis))
            return { action: "replace" } as const;

          // A child dies with its parent: after the root token is replaced, every stored child is
          // refused, whatever its expiry says. Replace a token the platform refuses; a check that
          // gets no clear answer fails the plan rather than replacing working tokens.
          if ((yield* status(output.token)) === "refused") return { action: "replace" } as const;
        }),
        read: ({ output }) => Effect.succeed(output),
        reconcile: Effect.fn(function* ({ news, output }) {
          if (output) return output;

          const value = tokenSettings(news.brain);
          const mint = news.purpose === "brain" ? brainMint(value) : relayMint(value);
          const minted = yield* sdk.mintToken(mint);

          // A token the platform refuses is revoked again rather than handed on.
          yield* inspect(minted.token).pipe(
            Effect.tapError(() => sdk.revokeToken(minted.token).pipe(Effect.ignore)),
          );

          return { id: minted.id, token: minted.token, expiresAt: minted.expiresAt };
        }),
        delete: Effect.fn(function* ({ output }) {
          // Already refused (revoked or expired): nothing left to revoke.
          if ((yield* status(output.token)) === "accepted") yield* sdk.revokeToken(output.token);
        }),
      };
    }),
  );

// ── Actions on the Brain host ──────────────────────────────────────────────

/** The root Sprites token. Actions get it from context, so it is never an input kept in state. */
export class SpritesRootToken extends Context.Service<
  SpritesRootToken,
  Redacted.Redacted<string>
>()("@remote-opencode/infra/SpritesRootToken") {}

/** `fly sprites` with the root token, for the host actions. */
const spriteCli =
  (token: Redacted.Redacted<string>): Command =>
  (program, args, input, environment) =>
    run(program, args, input, { ...environment, SPRITE_TOKEN: Redacted.value(token) });

const host = { organization: ORGANIZATION, brain: BRAIN };

/** The org `sshd` grant, the Brain's label and the labelled Sandbox template (`setup`). */
export const SandboxNetworkSetup = Action(
  "SandboxNetworkSetup",
  Effect.gen(function* () {
    const sdk = yield* SpritesSdk;

    return Effect.fn("SandboxNetworkSetup")(function* (input: {
      readonly brain: string;
      readonly generation: string;
      readonly image: string | null;
    }) {
      const done = yield* setup(tokenSettings(input.brain)).pipe(
        Effect.provideService(SpritesSdk, sdk),
      );

      for (const line of done) yield* Effect.log(line);

      return { generation: input.generation };
    });
  }),
);

export interface BrainHostInput {
  readonly generation: string;
  /** `hostSetupDigest`: the setup scripts and pinned tool versions. */
  readonly setup: string;
  readonly versions: HostVersions;
  readonly password: Redacted.Redacted<string>;
  readonly brainToken: Redacted.Redacted<string>;
}

/** Toolchains, Service entrypoint, launcher, password and Brain token on the Brain host. */
export const BrainHost = Action(
  "BrainHost",
  Effect.gen(function* () {
    const command = spriteCli(yield* SpritesRootToken);

    return Effect.fn("BrainHost")(function* (input: BrainHostInput) {
      yield* Effect.try({
        try: () =>
          setupBrainHost(command, settings(host), repositoryRoot, input.versions, {
            password: Redacted.value(input.password),
            brainToken: Redacted.value(input.brainToken),
          }),
        catch: deployFailure("Brain host setup failed"),
      });

      return { generation: input.generation, setup: input.setup };
    });
  }),
);

// ── agents-config ──────────────────────────────────────────────────────────

export interface AgentsConfigProps {
  readonly generation: string;
  readonly repository: string;
  /** The default branch's head commit; null when it could not be read, so the sync runs anyway. */
  readonly revision: string | null;
}

export interface AgentsConfigAttributes {
  readonly outcome: "synced" | "failed";
  /** The commit the Brain has installed, when the sync succeeded. */
  readonly revision: string | null;
}

/**
 * The User's agents-config on the Brain. A failed sync is a warning, never a failed deploy: the
 * Brain keeps its previous config and the release goes ahead. A resource rather than an Action, so
 * a failed attempt is retried by the next deploy instead of being recorded as done.
 */
export type AgentsConfig = Resource<
  "RemoteOpenCode.AgentsConfig",
  AgentsConfigProps,
  AgentsConfigAttributes
>;

export const AgentsConfig = Resource<AgentsConfig>("RemoteOpenCode.AgentsConfig");

export type AgentsSyncRunner = (repository: string) => Effect.Effect<AgentsSync>;

/** The sync over `fly sprites` with the root token. */
const syncOverSprite = Effect.gen(function* () {
  const command = spriteCli(yield* SpritesRootToken);

  const runner: AgentsSyncRunner = (repository) =>
    Effect.sync(() => trySyncAgentsConfig(command, settings(host), repository));

  return runner;
});

/** Whether the next deploy must sync again: the inputs moved, the head is unknown, or it failed. */
export const agentsSyncDue = (
  olds: AgentsConfigProps,
  news: AgentsConfigProps,
  output: AgentsConfigAttributes | undefined,
) =>
  news.revision === null ||
  output?.outcome !== "synced" ||
  olds.generation !== news.generation ||
  olds.repository !== news.repository ||
  olds.revision !== news.revision;

/** The provider over `runner`, which runs the sync on the Brain; tests pass an in-memory one. */
export const agentsConfigProviderWith = <R>(runner: Effect.Effect<AgentsSyncRunner, never, R>) =>
  Provider.effect(
    AgentsConfig,
    Effect.gen(function* () {
      const runSync = yield* runner;

      return {
        diff: ({ olds, news, output }) =>
          Effect.sync(() =>
            isResolved(news) && olds !== undefined && agentsSyncDue(olds, news, output)
              ? ({ action: "update" } as const)
              : undefined,
          ),
        read: ({ output }) => Effect.succeed(output),
        reconcile: Effect.fn(function* ({ news }) {
          const result = yield* runSync(news.repository);

          if (result.outcome === "failed") {
            yield* Effect.logWarning(
              `agents-config sync failed (${result.reason}); the Brain keeps its previous synced config, and the next deploy retries`,
            );

            return { outcome: "failed", revision: null } satisfies AgentsConfigAttributes;
          }

          return { outcome: "synced", revision: result.revision } satisfies AgentsConfigAttributes;
        }),
        delete: () => Effect.void,
      };
    }),
  );

/** The sync over `fly sprites` with the root token. */
export const AgentsConfigProvider = () => agentsConfigProviderWith(syncOverSprite);

// ── The release ────────────────────────────────────────────────────────────

/** The host steps of a release; the Action builds them over `fly sprites`, tests in memory. */
export interface ReleaseSteps {
  /** The active release's digest, or undefined before the first activation. */
  readonly active: Effect.Effect<string | undefined, BrainDeployError>;
  /** Uploads and activates the release; returns its digest. */
  readonly deploy: Effect.Effect<string, BrainDeployError>;
  /** The authenticated API on the Brain and `/healthz` through the private URL. */
  readonly check: Effect.Effect<void, BrainDeployError>;
  readonly rollback: (
    failed: string,
    replaced: string | undefined,
  ) => Effect.Effect<Rollback, BrainDeployError>;
}

/**
 * Activates the release `digest` and checks it. Any failure once activation has started, during
 * activation (the link may already have switched) or in the checks, rolls back to the release it
 * replaced, which leaves the Brain alone when `digest` never became active or was already active.
 * The deploy then fails.
 */
export const releaseBrain = Effect.fn("releaseBrain")(function* (
  steps: ReleaseSteps,
  digest: string,
) {
  const replaced = yield* steps.active;

  const attempt = yield* Effect.result(
    Effect.andThen(steps.deploy, (deployed) => Effect.as(steps.check, deployed)),
  );

  if (Result.isSuccess(attempt)) return attempt.success;

  const failure = attempt.failure.message;

  const rolledBack = yield* steps
    .rollback(digest, replaced)
    .pipe(
      Effect.mapError(
        (error) =>
          new BrainDeployError({ message: `${failure}; rollback also failed: ${error.message}` }),
      ),
    );

  return yield* new BrainDeployError({
    message: `${failure}; ${
      rolledBack.outcome === "rolled-back"
        ? `rolled back to ${rolledBack.to}`
        : "the Brain was left on its active release"
    }`,
  });
});

/**
 * Uploads and activates the Brain runtime, then checks the authenticated API on the Brain and
 * `/healthz` through the private URL with the relay's token (`releaseBrain`).
 */
export const BrainRelease = Action(
  "BrainRelease",
  Effect.gen(function* () {
    const sdk = yield* SpritesSdk;
    const command = spriteCli(yield* SpritesRootToken);
    const selected = settings(host);

    return Effect.fn("BrainRelease")(function* (input: {
      readonly host: { readonly generation: string };
      readonly agents: { readonly outcome: string };
      readonly digest: string;
      readonly relayToken: Redacted.Redacted<string>;
    }) {
      const digest = yield* releaseBrain(
        {
          active: Effect.try({
            try: () => activeRuntime(command, selected),
            catch: deployFailure("The active release could not be read"),
          }),
          deploy: Effect.try({
            try: () => deployRuntime(command, selected, repositoryRoot),
            catch: deployFailure("The release could not be activated"),
          }),
          check: Effect.andThen(
            Effect.try({
              try: () => verify(command, selected),
              catch: deployFailure("The Brain did not answer its authenticated API"),
            }),
            brainHealth(verifyRelay(tokenSettings(BRAIN))(input.relayToken)).pipe(
              Effect.provideService(SpritesSdk, sdk),
              Effect.mapError(deployFailure("The Brain's private URL did not answer /healthz")),
            ),
          ),
          rollback: (failed, replaced) =>
            Effect.try({
              try: () => rollbackRuntime(command, selected, failed, replaced),
              catch: deployFailure("Rollback failed"),
            }),
        },
        input.digest,
      );

      return { digest };
    });
  }),
);

// ── The Sandbox template ───────────────────────────────────────────────────

export interface SandboxTemplateProps {
  /** The Brain host's generation: a recreated Brain (and template) prepares it again. */
  readonly generation: string;
  /** The active release's digest: a release may fork from another checkpoint. */
  readonly release: string;
}

export interface SandboxTemplateAttributes {
  readonly outcome: "ready" | "failed";
  /** The checkpoint the release forks from, when it is ready. */
  readonly checkpoint: string | null;
}

/**
 * The Sandbox template's checkpoint for the active release, built ahead of the first Project
 * creation. The released Brain prepares it (`brain.lifecycle.prepareTemplate`), so the checkpoint
 * is the one its forks name. A failure is a warning, never a failed deploy: Project creation
 * still builds a missing checkpoint itself. A resource rather than an Action, so a failed attempt
 * is retried by the next deploy instead of being recorded as done.
 */
export type SandboxTemplate = Resource<
  "RemoteOpenCode.SandboxTemplate",
  SandboxTemplateProps,
  SandboxTemplateAttributes
>;

export const SandboxTemplate = Resource<SandboxTemplate>("RemoteOpenCode.SandboxTemplate");

/** Whether the next deploy must prepare it again: a new release or Brain, or the last one failed. */
export const templateDue = (
  olds: SandboxTemplateProps,
  news: SandboxTemplateProps,
  output: SandboxTemplateAttributes | undefined,
) =>
  output?.outcome !== "ready" ||
  olds.generation !== news.generation ||
  olds.release !== news.release;

/** The provider over `runner`, which asks the Brain; tests pass an in-memory one. */
export const sandboxTemplateProviderWith = <R>(
  runner: Effect.Effect<Effect.Effect<TemplatePreparation>, never, R>,
) =>
  Provider.effect(
    SandboxTemplate,
    Effect.gen(function* () {
      const prepare = yield* runner;

      return {
        diff: ({ olds, news, output }) =>
          Effect.sync(() =>
            isResolved(news) && olds !== undefined && templateDue(olds, news, output)
              ? ({ action: "update" } as const)
              : undefined,
          ),
        read: ({ output }) => Effect.succeed(output),
        reconcile: Effect.fn(function* () {
          const result = yield* prepare;

          if (result.outcome === "failed") {
            yield* Effect.logWarning(
              `The Sandbox template was not prepared (${result.reason}); the first Project creation builds it, and the next deploy retries`,
            );

            return { outcome: "failed", checkpoint: null } satisfies SandboxTemplateAttributes;
          }

          yield* Effect.log(
            result.built
              ? `Built the Sandbox template's checkpoint ${result.checkpoint}`
              : `The Sandbox template already has checkpoint ${result.checkpoint}`,
          );

          return {
            outcome: "ready",
            checkpoint: result.checkpoint,
          } satisfies SandboxTemplateAttributes;
        }),
        delete: () => Effect.void,
      };
    }),
  );

/** The preparation over `fly sprites` with the root token. */
const prepareOverSprite = Effect.gen(function* () {
  const command = spriteCli(yield* SpritesRootToken);

  return Effect.sync(() => tryPrepareTemplate(command, settings(host)));
});

export const SandboxTemplateProvider = () => sandboxTemplateProviderWith(prepareOverSprite);

/** The providers of this module's resources; they need `SpritesSdk` and `SpritesRootToken`. */
export const brainProviders = () =>
  Layer.mergeAll(
    SpriteProvider(),
    SpriteTokenProvider(),
    AgentsConfigProvider(),
    SandboxTemplateProvider(),
  );

// ── The Brain ──────────────────────────────────────────────────────────────

/**
 * The Brain Sprite, its tokens and password, host setup, the agents-config sync and the runtime
 * release. Needs `SpritesSdk` and `SpritesRootToken` (the root token, which never reaches a Sprite).
 */
export const brain = Effect.gen(function* () {
  const versions = hostVersions(repositoryRoot);
  const repository = agentsRepository();

  const brainSprite = yield* Sprite("Brain", { name: BRAIN, label: SandboxNetwork.brainLabel });
  const password = yield* Random("BrainPassword");
  const brainToken = yield* SpriteToken("BrainToken", { purpose: "brain", brain: BRAIN });

  // Scoped to the Brain Sprite by name, which the platform accepts only once the Sprite exists.
  const relayToken = yield* SpriteToken("RelayToken", {
    purpose: "relay",
    brain: brainSprite.name,
  });

  yield* SandboxNetworkSetup({
    brain: brainSprite.name,
    generation: brainSprite.id,
    image: BaseImage.ref,
  });

  const hostSetup = yield* BrainHost({
    generation: brainSprite.id,
    setup: hostSetupDigest(repositoryRoot, versions),
    versions,
    password: password.text,
    brainToken: brainToken.token,
  });

  // An unreadable head (GitHub unreachable) must not stop releases or token renewal.
  const revision = yield* Effect.try({
    try: () => agentsHead(run, repository),
    catch: deployFailure("The agents-config head commit could not be read"),
  }).pipe(
    Effect.tapError((error) => Effect.logWarning(`${error.message}; syncing anyway`)),
    Effect.orElseSucceed(() => null),
  );

  const agents = yield* AgentsConfig("AgentsConfigSync", {
    generation: hostSetup.generation,
    repository,
    revision,
  });

  const release = yield* BrainRelease({
    host: hostSetup,
    agents: { outcome: agents.outcome },
    digest: runtimeDigest(repositoryRoot),
    relayToken: relayToken.token,
  });

  // After the release, so the Brain that forks from the checkpoint is the one that names it.
  yield* SandboxTemplate("SandboxTemplate", {
    generation: hostSetup.generation,
    release: release.digest,
  });

  return { origin: brainSprite.origin, password: password.text, relayToken: relayToken.token };
});
