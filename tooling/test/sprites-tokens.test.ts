import { BaseImage, SandboxNetwork } from "@remote-opencode/contracts";
import { SpritesSdk, type SpriteInfo } from "@remote-opencode/sprites";
import { Effect, Result } from "effect";
import { describe, expect, test } from "vite-plus/test";
import {
  AdminError,
  BRAIN_ACTIONS,
  brainHealth,
  brainMint,
  relayMint,
  settings,
  setup,
  type Settings,
} from "../sprites-tokens.ts";

const value = (environment: NodeJS.ProcessEnv = {}) =>
  Effect.runPromise(settings({ SPRITES_BRAIN: "brain-one", ...environment }));

const sprite = (name: string, labels: readonly string[] = []): SpriteInfo => ({
  id: name,
  name,
  labels: [...labels],
});

/** The in-memory organisation. */
const organisation = (sprites: readonly SpriteInfo[]) => ({
  layer: SpritesSdk.layerTest({ sprites }),
});

describe("settings and mints", () => {
  test("need an explicit Brain and keep the template inside the Brain token's prefix", async () => {
    await expect(Effect.runPromise(settings({}))).rejects.toThrow(/SPRITES_BRAIN/);
    await expect(value({ SPRITES_TEMPLATE: "tpl-other" })).rejects.toThrow(/prefix/);
    expect((await value()).template).toBe(SandboxNetwork.template);
  });

  test("the Brain child manages only sbx- Sprites with the decided actions and a cap", async () => {
    const mint = brainMint(await value());

    expect(mint).toMatchObject({ namePrefix: "sbx-", maxSprites: 1000, ttl: "90 days" });
    expect([...(mint.sprites ?? [])]).toEqual([["*", BRAIN_ACTIONS]]);
    expect(BRAIN_ACTIONS).toContain("destroy");
    expect(BRAIN_ACTIONS).not.toContain("proxy");
  });

  test("the relay child may only proxy to the Brain Sprite", async () => {
    const mint = relayMint(await value());

    expect([...(mint.sprites ?? [])]).toEqual([["brain-one", ["proxy"]]]);
    expect(mint.namePrefix).toBeUndefined();
    expect(mint.maxSprites).toBeUndefined();
  });
});

describe("setup", () => {
  test("makes the grant, the Brain label and the labelled template once", async () => {
    const { layer } = organisation([sprite("brain-one", ["other"])]);
    const settled: Settings = await value();

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* setup(settled);
        const second = yield* setup(settled);
        const sdk = yield* SpritesSdk;

        return {
          first,
          second,
          brain: yield* sdk.get("brain-one"),
          template: yield* sdk.get(SandboxNetwork.template),
          grants: yield* sdk.listGrants({ scope: "org" }),
        };
      }).pipe(Effect.provide(layer)),
    );

    expect(result.first).toHaveLength(3);
    expect(result.second).toEqual([]);
    expect(result.brain.labels).toEqual(["other", SandboxNetwork.brainLabel]);
    expect(result.template.labels).toEqual([SandboxNetwork.sandboxLabel]);
    expect(result.grants).toMatchObject([
      {
        id: SandboxNetwork.grant,
        service: SandboxNetwork.service,
        sourceLabels: [SandboxNetwork.brainLabel],
        targetLabels: [SandboxNetwork.sandboxLabel],
      },
    ]);
  });

  test("creates the template from the pinned image and reports, never replaces, an old one", async () => {
    const image = `${BaseImage.repository}:sha-1@sha256:${"b".repeat(64)}`;
    const settled: Settings = await value();
    const fresh = organisation([sprite("brain-one")]);

    const created = await Effect.runPromise(
      Effect.gen(function* () {
        const done = yield* setup(settled, { ref: image });

        return { done, template: yield* (yield* SpritesSdk).get(SandboxNetwork.template) };
      }).pipe(Effect.provide(fresh.layer)),
    );

    expect(created.done).toContain(`created template ${SandboxNetwork.template} from ${image}`);
    expect(created.template.image).toBe(image);

    const old = organisation([
      sprite("brain-one", [SandboxNetwork.brainLabel]),
      sprite(SandboxNetwork.template, [SandboxNetwork.sandboxLabel]),
    ]);

    const reported = await Effect.runPromise(
      Effect.gen(function* () {
        const done = yield* setup(settled, { ref: image });

        return { done, template: yield* (yield* SpritesSdk).get(SandboxNetwork.template) };
      }).pipe(Effect.provide(old.layer)),
    );

    expect(reported.done.at(-1)).toContain("runs the Sprites base image, not the pinned");
    expect(reported.template.image).toBeUndefined();
  });

  test("refuses to adopt a same-named grant joining other labels", async () => {
    const { layer } = organisation([sprite("brain-one")]);

    const error = await Effect.runPromise(
      Effect.gen(function* () {
        yield* (yield* SpritesSdk).createGrant({
          scope: "org",
          id: SandboxNetwork.grant,
          service: "sshd",
          sourceLabels: ["someone-else"],
          targetLabels: [SandboxNetwork.sandboxLabel],
        });

        return yield* setup(yield* settings({ SPRITES_BRAIN: "brain-one" })).pipe(Effect.flip);
      }).pipe(Effect.provide(layer)),
    );

    expect(error.reason).toContain("is not replaced");
  });
});

describe("health", () => {
  test("health retries a cold Brain a bounded number of times", async () => {
    const { layer } = organisation([sprite("brain-one")]);
    let calls = 0;

    const check = (succeedOn: number) =>
      Effect.suspend(() =>
        ++calls >= succeedOn
          ? Effect.void
          : Effect.fail(new AdminError({ reason: "The Brain's URL did not answer" })),
      );

    expect(
      await Effect.runPromise(brainHealth(check(3), 5, "0 millis").pipe(Effect.provide(layer))),
    ).toEqual({ health: "ok" });
    expect(calls).toBe(3);

    calls = 0;

    const failed = await Effect.runPromise(
      Effect.result(brainHealth(check(10), 4, "0 millis").pipe(Effect.provide(layer))),
    );

    expect(Result.isFailure(failed)).toBe(true);
    expect(calls).toBe(4);
  });
});
