import { BaseImage, SandboxNetwork } from "@remote-opencode/contracts";
import {
  SpritesError,
  SpritesSdk,
  type SpriteInfo,
  type TokenInfo,
} from "@remote-opencode/sprites";
import { Unowned } from "alchemy/AdoptPolicy";
import type { ProviderService } from "alchemy/Provider";
import { Effect, Layer, Redacted } from "effect";
import { describe, expect, test } from "vite-plus/test";
import {
  AgentsConfig,
  agentsConfigProviderWith,
  agentsSyncDue,
  BRAIN,
  BrainDeployError,
  releaseBrain,
  SandboxTemplate,
  sandboxTemplateProviderWith,
  Sprite,
  SpriteProvider,
  SpriteToken,
  SpriteTokenProvider,
  templateDue,
  tokenDue,
  TOKEN_RENEW_DAYS,
  type AgentsConfigAttributes,
  type AgentsConfigProps,
  type ReleaseSteps,
  type SandboxTemplateAttributes,
  type SandboxTemplateProps,
  type SpriteProps,
  type SpriteTokenProps,
} from "../../infra/brain.ts";
import type { TemplatePreparation } from "../deploy/bootstrap.ts";
import { AdminError, type Inspect, type TokenStatus } from "../sprites-tokens.ts";

/** The in-memory organisation, with the private URL the platform gives every Sprite. */
const organisation = (sprites: readonly SpriteInfo[] = []) =>
  Layer.effect(
    SpritesSdk,
    Effect.map(SpritesSdk, (sdk) => {
      const withUrl = (info: SpriteInfo): SpriteInfo => ({
        ...info,
        url: `https://${info.name}-org.sprites.app`,
      });

      return SpritesSdk.of({
        ...sdk,
        get: (name) => sdk.get(name).pipe(Effect.map(withUrl)),
        create: (name, labels, options) =>
          sdk.create(name, labels, options).pipe(Effect.map(withUrl)),
      });
    }),
  ).pipe(Layer.provide(SpritesSdk.layerTest({ sprites })));

/** `tokens/self`: a minted token is accepted until it is revoked. */
const tokensSelf = () => {
  const revoked = new Set<string>();

  const inspect: Inspect = (token) =>
    revoked.has(Redacted.value(token))
      ? Effect.fail(new SpritesError({ reason: "upstream", code: "unauthorized" }))
      : Effect.succeed<TokenInfo>({
          id: Redacted.value(token),
          format: "macaroon",
          maxChildTtlSeconds: 0,
          spritesCreated: 0,
          maxSprites: null,
          expiresAt: "2027-03-08T00:00:00Z",
        });

  const status: TokenStatus = (token) =>
    Effect.succeed(revoked.has(Redacted.value(token)) ? "refused" : "accepted");

  const revoke = (token: string) => Effect.sync(() => void revoked.add(token));

  return { inspect, status, revoke };
};

// The engine's lifecycle arguments. SAFETY: these providers never read the plan session or
// bindings, so neither needs a real value.
const lifecycle = {
  id: "Brain",
  fqn: "Brain",
  instanceId: "instance",
  session: undefined as never,
  bindings: [] as never,
  oldBindings: [] as never,
  newBindings: [] as never,
};

const run = <A, E>(effect: Effect.Effect<A, E, SpritesSdk>, sprites: readonly SpriteInfo[] = []) =>
  Effect.runPromise(effect.pipe(Effect.provide(organisation(sprites))));

const spriteProvider = Effect.gen(function* () {
  const provider: ProviderService<Sprite> = yield* Sprite.Provider.pipe(
    Effect.provide(SpriteProvider()),
  );

  return provider;
});

const brainProps: SpriteProps = { name: BRAIN, label: SandboxNetwork.brainLabel };

describe("Sprite", () => {
  test("creates the labelled Brain, then reads it back as its own", async () => {
    const result = await run(
      Effect.gen(function* () {
        const provider = yield* spriteProvider;

        const created = yield* provider.reconcile({
          ...lifecycle,
          news: brainProps,
          olds: undefined,
          output: undefined,
        });

        const read = yield* provider.read!({ ...lifecycle, olds: brainProps, output: created });
        const info = yield* (yield* SpritesSdk).get(BRAIN);

        return { created, read, info };
      }),
    );

    expect(result.created).toEqual({
      name: BRAIN,
      id: `test-${BRAIN}`,
      origin: `https://${BRAIN}-org.sprites.app`,
      image: BaseImage.ref ?? undefined,
    });
    expect(result.read).toEqual(result.created);
    expect(result.info.labels).toEqual([SandboxNetwork.brainLabel]);
  });

  test("a same-named Sprite it did not create reads as unowned", async () => {
    const read = await run(
      Effect.gen(function* () {
        const provider = yield* spriteProvider;

        return yield* provider.read!({ ...lifecycle, olds: brainProps, output: undefined });
      }),
      [{ id: "someone-else", name: BRAIN, labels: [] }],
    );

    expect(read !== undefined && Unowned.is(read)).toBe(true);
  });

  test("a rename replaces the Sprite and a label change updates it in place", async () => {
    const diffs = await run(
      Effect.gen(function* () {
        const provider = yield* spriteProvider;

        const diff = (news: SpriteProps) =>
          provider.diff!({
            ...lifecycle,
            olds: brainProps,
            news,
            output: undefined,
          });

        return [
          yield* diff({ ...brainProps, name: "brain-other" }),
          yield* diff({ ...brainProps, label: "other" }),
          yield* diff(brainProps),
        ];
      }),
    );

    expect(diffs).toEqual([{ action: "replace" }, { action: "update" }, undefined]);
  });

  test("delete destroys only the Sprite it created", async () => {
    const remaining = await run(
      Effect.gen(function* () {
        const provider = yield* spriteProvider;
        const sdk = yield* SpritesSdk;
        const output = { name: BRAIN, id: "another-generation", origin: "x", image: undefined };

        yield* provider.delete({ ...lifecycle, olds: brainProps, output });
        const kept = yield* sdk.get(BRAIN).pipe(Effect.option);

        yield* provider.delete({
          ...lifecycle,
          olds: brainProps,
          output: { ...output, id: "mine" },
        });

        return { kept, gone: yield* sdk.get(BRAIN).pipe(Effect.option) };
      }),
      [{ id: "mine", name: BRAIN, labels: [] }],
    );

    expect(remaining.kept._tag).toBe("Some");
    expect(remaining.gone._tag).toBe("None");
  });
});

/** The organisation, where revoking a token also makes `tokens/self` refuse it. */
const revoking = (self: ReturnType<typeof tokensSelf>) =>
  Layer.effect(
    SpritesSdk,
    Effect.map(SpritesSdk, (sdk) => {
      const revokeToken = (token: Redacted.Redacted<string>) =>
        sdk.revokeToken(token).pipe(Effect.tap(() => self.revoke(Redacted.value(token))));

      return SpritesSdk.of({ ...sdk, revokeToken });
    }),
  ).pipe(Layer.provide(organisation()));

describe("SpriteToken", () => {
  const relay: SpriteTokenProps = { purpose: "relay", brain: BRAIN };

  const tokenProvider = (inspect: Inspect, status: TokenStatus = tokensSelf().status) =>
    Effect.gen(function* () {
      const provider: ProviderService<SpriteToken> = yield* SpriteToken.Provider.pipe(
        Effect.provide(SpriteTokenProvider(inspect, status)),
      );

      return provider;
    });

  test("mints once, keeps the token across reconciles, and revokes it on delete", async () => {
    const self = tokensSelf();

    const result = await run(
      Effect.gen(function* () {
        const provider = yield* tokenProvider(self.inspect, self.status);

        const minted = yield* provider.reconcile({
          ...lifecycle,
          news: relay,
          olds: undefined,
          output: undefined,
        });

        const again = yield* provider.reconcile({
          ...lifecycle,
          news: relay,
          olds: relay,
          output: minted,
        });

        yield* provider.delete({ ...lifecycle, olds: relay, output: minted });

        return { minted, again };
      }).pipe(Effect.provide(revoking(self))),
    );

    expect(result.again).toBe(result.minted);
    expect(Redacted.value(result.minted.token)).toMatch(/^test-token-/);
    expect(
      await Effect.runPromise(Effect.result(self.inspect(result.minted.token))).then(
        (outcome) => outcome._tag,
      ),
    ).toBe("Failure");
  });

  test("a token the platform refuses is revoked again and never handed on", async () => {
    const refused: Inspect = () => Effect.fail(new SpritesError({ reason: "upstream" }));
    const self = tokensSelf();

    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const provider = yield* tokenProvider(refused);

        return yield* provider
          .reconcile({ ...lifecycle, news: relay, olds: undefined, output: undefined })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(revoking(self))),
    );

    expect(error._tag).toBe("SpritesError");
    // The one minted token is now refused by `tokens/self`: it was revoked.
    const minted = Redacted.make("test-token-1");
    expect((await Effect.runPromise(Effect.result(self.inspect(minted))))._tag).toBe("Failure");
  });

  test("is replaced when its purpose or Brain changes, or within 45 days of expiry", async () => {
    const now = Date.parse("2026-12-12T00:00:00Z");
    expect(TOKEN_RENEW_DAYS).toBe(45);
    expect(tokenDue("2027-03-12T00:00:00Z", now)).toBe(false);
    expect(tokenDue("2027-01-20T00:00:00Z", now)).toBe(true);
    expect(tokenDue(null, now)).toBe(true);

    const diffs = await run(
      Effect.gen(function* () {
        const provider = yield* tokenProvider(tokensSelf().inspect);
        const output = { id: "t", token: Redacted.make("t"), expiresAt: "2999-01-01T00:00:00Z" };

        const diff = (news: SpriteTokenProps, expiresAt = output.expiresAt) =>
          provider.diff!({
            ...lifecycle,
            olds: relay,
            news,
            output: { ...output, expiresAt },
          });

        return [
          yield* diff({ ...relay, purpose: "brain" }),
          yield* diff({ ...relay, brain: "brain-other" }),
          yield* diff(relay, "2000-01-01T00:00:00Z"),
          yield* diff(relay),
        ];
      }),
    );

    expect(diffs).toEqual([
      { action: "replace" },
      { action: "replace" },
      { action: "replace" },
      undefined,
    ]);
  });

  test("a token the platform refuses is replaced, whatever its expiry (a replaced root token)", async () => {
    const self = tokensSelf();

    const diff = await run(
      Effect.gen(function* () {
        const provider = yield* tokenProvider(self.inspect, self.status);
        const output = { id: "t", token: Redacted.make("t"), expiresAt: "2999-01-01T00:00:00Z" };

        yield* self.revoke("t");

        return yield* provider.diff!({ ...lifecycle, olds: relay, news: relay, output });
      }),
    );

    expect(diff).toEqual({ action: "replace" });
  });

  test("a check that gets no clear answer fails the plan instead of replacing working tokens", async () => {
    const unanswered: TokenStatus = () =>
      Effect.fail(new AdminError({ reason: "tokens/self answered 503" }));

    const error = await run(
      Effect.gen(function* () {
        const provider = yield* tokenProvider(tokensSelf().inspect, unanswered);
        const output = { id: "t", token: Redacted.make("t"), expiresAt: "2999-01-01T00:00:00Z" };

        return yield* provider.diff!({ ...lifecycle, olds: relay, news: relay, output }).pipe(
          Effect.flip,
        );
      }),
    );

    expect(error).toBeInstanceOf(AdminError);
    expect(error.message).toBe("tokens/self answered 503");
  });
});

describe("releaseBrain", () => {
  const releases = { replaced: "1".repeat(64), candidate: "2".repeat(64) };

  /** Steps that record what ran; `fail` names the step that fails. */
  const steps = (fail?: "deploy" | "check" | "rollback") => {
    const calls: string[] = [];

    const step = <A>(name: string, value: A) =>
      Effect.suspend(() => {
        calls.push(name);

        return fail === name
          ? Effect.fail(new BrainDeployError({ message: `${name} failed` }))
          : Effect.succeed(value);
      });

    const value: ReleaseSteps = {
      active: step("active", releases.replaced),
      deploy: step("deploy", releases.candidate),
      check: step("check", undefined),
      rollback: (failed, replaced) =>
        step(`rollback ${failed.slice(0, 1)} ${replaced?.slice(0, 1)}`, {
          outcome: "rolled-back" as const,
          from: failed,
          to: replaced ?? "",
        }),
    };

    if (fail === "rollback")
      return {
        calls,
        value: {
          ...value,
          check: step("check-failing", undefined).pipe(
            Effect.andThen(Effect.fail(new BrainDeployError({ message: "check failed" }))),
          ),
          rollback: () => Effect.fail(new BrainDeployError({ message: "no previous release" })),
        } satisfies ReleaseSteps,
      };

    return { calls, value };
  };

  test("a healthy release is not rolled back", async () => {
    const { calls, value } = steps();

    expect(await Effect.runPromise(releaseBrain(value, releases.candidate))).toBe(
      releases.candidate,
    );
    expect(calls).toEqual(["active", "deploy", "check"]);
  });

  test("failed checks roll back to the replaced release, then fail the deploy", async () => {
    const { calls, value } = steps("check");
    const error = await Effect.runPromise(Effect.flip(releaseBrain(value, releases.candidate)));

    expect(calls).toEqual(["active", "deploy", "check", "rollback 2 1"]);
    expect(error.message).toBe(`check failed; rolled back to ${releases.replaced}`);
  });

  test("a failure during activation also rolls back, since the link may already have switched", async () => {
    const { calls, value } = steps("deploy");
    const error = await Effect.runPromise(Effect.flip(releaseBrain(value, releases.candidate)));

    expect(calls).toEqual(["active", "deploy", "rollback 2 1"]);
    expect(error.message).toContain("deploy failed; rolled back");
  });

  test("a failed rollback is reported with the original failure", async () => {
    const { value } = steps("rollback");
    const error = await Effect.runPromise(Effect.flip(releaseBrain(value, releases.candidate)));

    expect(error.message).toBe("check failed; rollback also failed: no previous release");
  });
});

describe("AgentsConfig", () => {
  const props: AgentsConfigProps = {
    generation: "brain-1",
    repository: "https://github.com/o/agents-config.git",
    revision: "a".repeat(40),
  };

  const synced: AgentsConfigAttributes = { outcome: "synced", revision: props.revision };
  const failed: AgentsConfigAttributes = { outcome: "failed", revision: null };

  test("syncs again when its inputs move, the head is unknown, or the last attempt failed", () => {
    expect(agentsSyncDue(props, props, synced)).toBe(false);
    expect(agentsSyncDue(props, props, failed)).toBe(true);
    expect(agentsSyncDue(props, { ...props, revision: null }, synced)).toBe(true);
    expect(agentsSyncDue(props, { ...props, revision: "b".repeat(40) }, synced)).toBe(true);
    expect(agentsSyncDue(props, { ...props, generation: "brain-2" }, synced)).toBe(true);
  });

  test("a failed sync is a warning, recorded as failed so the next deploy retries it", async () => {
    let attempts = 0;

    // The first attempt fails, the next one succeeds.
    const sync = () =>
      Effect.sync(() => {
        attempts++;

        return attempts === 1
          ? { outcome: "failed" as const, reason: "mise install failed" }
          : { outcome: "synced" as const, revision: "c".repeat(40) };
      });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const provider: ProviderService<AgentsConfig> = yield* AgentsConfig.Provider.pipe(
          Effect.provide(agentsConfigProviderWith(Effect.succeed(sync))),
        );

        const first = yield* provider.reconcile({
          ...lifecycle,
          news: props,
          olds: undefined,
          output: undefined,
        });

        const plan = yield* provider.diff!({
          ...lifecycle,
          olds: props,
          news: props,
          output: first,
        });

        const second = yield* provider.reconcile({
          ...lifecycle,
          news: props,
          olds: props,
          output: first,
        });

        const settled = yield* provider.diff!({
          ...lifecycle,
          olds: props,
          news: props,
          output: second,
        });

        return { first, plan, second, settled };
      }),
    );

    expect(result.first).toEqual(failed);
    expect(result.plan).toEqual({ action: "update" });
    expect(result.second).toEqual({ outcome: "synced", revision: "c".repeat(40) });
    expect(result.settled).toBeUndefined();
  });
});

describe("SandboxTemplate", () => {
  const props: SandboxTemplateProps = { generation: "brain-1", release: "a".repeat(64) };
  const ready: SandboxTemplateAttributes = { outcome: "ready", checkpoint: "ro-1" };
  const failed: SandboxTemplateAttributes = { outcome: "failed", checkpoint: null };

  test("prepares again for a new release or Brain, or after a failed attempt", () => {
    expect(templateDue(props, props, ready)).toBe(false);
    expect(templateDue(props, props, failed)).toBe(true);
    expect(templateDue(props, props, undefined)).toBe(true);
    expect(templateDue(props, { ...props, release: "b".repeat(64) }, ready)).toBe(true);
    expect(templateDue(props, { ...props, generation: "brain-2" }, ready)).toBe(true);
  });

  test("a failed preparation is a warning, recorded as failed so the next deploy retries it", async () => {
    let attempts = 0;

    // The first attempt fails, the next one builds the checkpoint.
    const prepare = Effect.sync((): TemplatePreparation => {
      attempts++;

      return attempts === 1
        ? { outcome: "failed", reason: "brain.lifecycle did not become available" }
        : { outcome: "ready", checkpoint: "ro-1", built: true };
    });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const provider: ProviderService<SandboxTemplate> = yield* SandboxTemplate.Provider.pipe(
          Effect.provide(sandboxTemplateProviderWith(Effect.succeed(prepare))),
        );

        const first = yield* provider.reconcile({
          ...lifecycle,
          news: props,
          olds: undefined,
          output: undefined,
        });

        const plan = yield* provider.diff!({
          ...lifecycle,
          olds: props,
          news: props,
          output: first,
        });

        const second = yield* provider.reconcile({
          ...lifecycle,
          news: props,
          olds: props,
          output: first,
        });

        const settled = yield* provider.diff!({
          ...lifecycle,
          olds: props,
          news: props,
          output: second,
        });

        return { first, plan, second, settled };
      }),
    );

    expect(result.first).toEqual(failed);
    expect(result.plan).toEqual({ action: "update" });
    expect(result.second).toEqual(ready);
    expect(result.settled).toBeUndefined();
  });
});
