import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BaseImage, SandboxNetwork } from "@remote-opencode/contracts";
import {
  SpritesError,
  SpritesSdk,
  type SpriteInfo,
  type TokenInfo,
} from "@remote-opencode/sprites";
import { Effect, Layer, Option, Redacted, Ref, Result } from "effect";
import { describe, expect, test } from "vite-plus/test";
import { parse } from "yaml";
import {
  AdminError,
  BRAIN_ACTIONS,
  brainHealth,
  brainMint,
  createHost,
  DEPLOY_ACTIONS,
  deployMint,
  mintDeploy,
  presentedToken,
  revokeDeploy,
  brainTokenSlot,
  relayMint,
  relaySlot,
  rotate,
  settings,
  setup,
  type Inspect,
  type Settings,
  type TokenSlot,
} from "../sprites-tokens.ts";

const value = (environment: NodeJS.ProcessEnv = {}) =>
  Effect.runPromise(settings({ SPRITES_BRAIN: "brain-one", ...environment }));

const sprite = (name: string, labels: readonly string[] = []): SpriteInfo => ({
  id: name,
  name,
  labels: [...labels],
});

/**
 * The in-memory organisation, plus what `tokens/self` would say per token: a minted token is
 * accepted with its creation limit until it is revoked.
 */
const organisation = (sprites: readonly SpriteInfo[]) => {
  const limits = new Map<string, number | null>();
  const revoked = new Set<string>();
  const base = SpritesSdk.layerTest({ sprites });

  const layer = Layer.effect(
    SpritesSdk,
    Effect.map(SpritesSdk, (sdk) =>
      SpritesSdk.of({
        ...sdk,
        mintToken: (mint) =>
          sdk
            .mintToken(mint)
            .pipe(
              Effect.tap((minted) =>
                Effect.sync(() =>
                  limits.set(Redacted.value(minted.token), mint.maxSprites ?? null),
                ),
              ),
            ),
        revokeToken: (token) =>
          sdk
            .revokeToken(token)
            .pipe(Effect.tap(() => Effect.sync(() => revoked.add(Redacted.value(token))))),
      }),
    ),
  ).pipe(Layer.provide(base));

  const inspect: Inspect = (token) => {
    const key = Redacted.value(token);

    return limits.has(key) && !revoked.has(key)
      ? Effect.succeed<TokenInfo>({
          id: key,
          format: "macaroon",
          maxChildTtlSeconds: 0,
          spritesCreated: 0,
          maxSprites: limits.get(key) ?? null,
          expiresAt: "2027-03-08T00:00:00Z",
        })
      : Effect.fail(new SpritesError({ reason: "upstream", code: "unauthorized" }));
  };

  return { layer, inspect, revoked };
};

/** An in-memory slot, as the Brain's token file behaves: one value, replaced on install. */
const memorySlot = (failInstall = false) => {
  const held = Ref.makeUnsafe(Option.none<Redacted.Redacted<string>>());

  const slot: TokenSlot = {
    name: "brain",
    current: Ref.get(held),
    install: (token) =>
      failInstall
        ? Effect.fail(new AdminError({ reason: "install failed" }))
        : Ref.set(held, Option.some(token)),
  };

  return { slot, held: () => Effect.runSync(Ref.get(held)) };
};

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

  test("create makes one labelled host from the pin and refuses names outside the prefixes", async () => {
    const image = `${BaseImage.repository}:sha-1@sha256:${"c".repeat(64)}`;
    const { layer } = organisation([]);

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const made = yield* createHost("sbx-dogfood", SandboxNetwork.sandboxLabel, { ref: image });

        const unpinned = yield* createHost("brain-dogfood", SandboxNetwork.brainLabel, {
          ref: null,
        });

        const outside = yield* createHost("other", SandboxNetwork.sandboxLabel).pipe(Effect.flip);

        const again = yield* createHost("sbx-dogfood", SandboxNetwork.sandboxLabel).pipe(
          Effect.flip,
        );

        return {
          made,
          unpinned,
          outside,
          again,
          info: yield* (yield* SpritesSdk).get("sbx-dogfood"),
        };
      }).pipe(Effect.provide(layer)),
    );

    expect(result.made).toEqual({ created: "sbx-dogfood", image });
    expect(result.unpinned.image).toBe("the Sprites base image");
    expect(result.info.labels).toEqual([SandboxNetwork.sandboxLabel]);
    expect(result.outside.reason).toContain("brain- or sbx-");
    expect(result.again.reason).toContain("could not be created");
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

describe("rotate", () => {
  test("installs a checked child, then revokes the previous one and confirms it is refused", async () => {
    const { layer, inspect, revoked } = organisation([]);
    const { slot, held } = memorySlot();
    const mint = brainMint(await value());

    const [first, second] = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* rotate(mint, slot, inspect, undefined, "0 millis");
        const firstToken = Option.getOrThrow(held());
        const second = yield* rotate(mint, slot, inspect, undefined, "0 millis");

        return [{ ...first, token: Redacted.value(firstToken) }, second] as const;
      }).pipe(Effect.provide(layer)),
    );

    expect(first).toMatchObject({ previous: "none", maxSprites: 1000 });
    expect(second).toMatchObject({ previous: "revoked", maxSprites: 1000 });
    expect(revoked).toEqual(new Set([first.token]));
    expect(Redacted.value(Option.getOrThrow(held()))).not.toBe(first.token);
    expect(JSON.stringify(second)).not.toContain(Redacted.value(Option.getOrThrow(held())));
  });

  test("a token that cannot be installed is revoked and the installed one kept", async () => {
    const { layer, inspect, revoked } = organisation([]);
    const { slot, held } = memorySlot(true);

    const result = await Effect.runPromise(
      Effect.result(rotate(brainMint(await value()), slot, inspect, undefined, "0 millis")).pipe(
        Effect.provide(layer),
      ),
    );

    expect(Result.isFailure(result) && result.failure.reason).toBe("install failed");
    expect(revoked.size).toBe(1);
    expect(Option.isNone(held())).toBe(true);
  });

  test("a token one relay slot accepted is not revoked when a later slot fails", async () => {
    const { layer, inspect, revoked } = organisation([]);
    const keychain = memorySlot();
    const worker = memorySlot(true);

    const result = await Effect.runPromise(
      Effect.result(
        rotate(
          relayMint(await value()),
          relaySlot([keychain.slot, worker.slot], Option.none()),
          inspect,
          undefined,
          "0 millis",
        ),
      ).pipe(Effect.provide(layer)),
    );

    expect(Result.isFailure(result) && result.failure.installed).toBe(true);
    expect(revoked.size).toBe(0);
    expect(Option.isSome(keychain.held())).toBe(true);
  });

  test("a partial relay install names the previous token's id for revocation by hand", async () => {
    const { layer, inspect, revoked } = organisation([]);
    const previous = Redacted.make("previous-relay-token");

    const result = await Effect.runPromise(
      Effect.result(
        rotate(
          relayMint(await value()),
          relaySlot([memorySlot().slot, memorySlot(true).slot], Option.some(previous)),
          inspect,
          undefined,
          "0 millis",
        ),
      ).pipe(Effect.provide(layer)),
    );

    // The test platform's previous token is unknown to tokens/self, so its id reads "unknown".
    expect(Result.isFailure(result) && result.failure.reason).toContain(
      "previous id unknown: once you know which one the holder uses, revoke the other",
    );
    expect(revoked.size).toBe(0);
  });

  /**
   * The Brain's token file behind root exec, whose install answer is lost: `write` says whether
   * the lost write still committed, `readable` whether the read-back exec answers.
   */
  const lostWrite = (base: Layer.Layer<SpritesSdk>, write: boolean, readable: boolean) =>
    Layer.effect(
      SpritesSdk,
      Effect.map(SpritesSdk, (sdk) => {
        let file = "token-on-disk-before";

        return SpritesSdk.of({
          ...sdk,
          exec: (_name, argv, options) =>
            Effect.suspend(() => {
              if (argv[3] === "install-token") {
                if (write && options?.input) file = Redacted.value(options.input);

                return Effect.fail(new SpritesError({ reason: "upstream" }));
              }

              if (argv[3] === "check-token")
                return readable
                  ? Effect.succeed({
                      stdout: `${createHash("sha256").update(file).digest("hex")}  -\n600\n`,
                      stderr: "",
                      exitCode: 0,
                    })
                  : Effect.fail(new SpritesError({ reason: "upstream" }));

              return Effect.succeed({ stdout: "", stderr: "", exitCode: 1 });
            }),
        });
      }),
    ).pipe(Layer.provide(base));

  test.each([
    { write: true, readable: true, outcome: "installed", revokedCount: 0 },
    { write: false, readable: true, outcome: "not installed", revokedCount: 1 },
    { write: true, readable: false, outcome: "unknown", revokedCount: 0 },
  ])(
    "a lost token-file write response is read back: $outcome",
    async ({ write, readable, outcome, revokedCount }) => {
      const { layer, inspect, revoked } = organisation([]);
      const settingsValue = await value();

      const result = await Effect.runPromise(
        Effect.result(
          Effect.flatMap(brainTokenSlot(settingsValue), (slot) =>
            rotate(brainMint(settingsValue), slot, inspect, undefined, "0 millis"),
          ),
        ).pipe(Effect.provide(lostWrite(layer, write, readable))),
      );

      expect(revoked.size).toBe(revokedCount);

      if (outcome === "installed") expect(Result.isSuccess(result)).toBe(true);
      else if (outcome === "not installed")
        expect(Result.isFailure(result) && result.failure.installed).toBeFalsy();
      else {
        expect(Result.isFailure(result) && result.failure.installed).toBe(true);
        expect(Result.isFailure(result) && result.failure.reason).toContain("New brain token id");
      }
    },
  );

  test("a child without its creation limit is not installed", async () => {
    const { layer, revoked } = organisation([]);
    const { slot, held } = memorySlot();

    const unlimited: Inspect = (token) =>
      Effect.succeed({
        id: Redacted.value(token),
        format: "macaroon",
        maxChildTtlSeconds: 0,
        spritesCreated: 0,
        maxSprites: null,
        expiresAt: null,
      });

    const result = await Effect.runPromise(
      Effect.result(rotate(brainMint(await value()), slot, unlimited, undefined, "0 millis")).pipe(
        Effect.provide(layer),
      ),
    );

    expect(Result.isFailure(result) && result.failure.reason).toContain("creation limit");
    expect(revoked.size).toBe(1);
    expect(Option.isNone(held())).toBe(true);
  });
});

describe("rotation workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/sprites-token-rotation.yml", "utf8"));

  test("runs only on schedule or dispatch, from main, in the sprites-admin environment", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.jobs.rotate.environment).toBe("sprites-admin");
    expect(workflow.jobs.rotate.if).toBe(
      "github.ref == 'refs/heads/main' && needs.gate.outputs.configured == 'true'",
    );
    // The environment's variables are visible only inside a job that entered it.
    expect(workflow.jobs.gate.environment).toBe("sprites-admin");
    expect(workflow.jobs.gate.if).toBe("github.ref == 'refs/heads/main'");
    expect(JSON.stringify(workflow.jobs.gate)).toContain("vars.SPRITES_BRAIN != ''");
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  test("the root token reaches only the Brain rotation step; the relay rotates locally", () => {
    const steps: Array<{ name?: string; if?: string; env?: Record<string, string>; run?: string }> =
      workflow.jobs.rotate.steps;

    const withRoot = steps.filter((step) => step.env?.SPRITES2_ROOT_TOKEN);

    expect(withRoot.map((step) => step.run)).toEqual([
      "node tooling/sprites-tokens.ts rotate brain",
    ]);
    expect(withRoot[0]?.if).toBeUndefined();
    expect(JSON.stringify(workflow)).not.toContain("rotate relay");
  });

  test("builds every workspace package the tool imports, with its dependencies", () => {
    const runs: string[] = workflow.jobs.rotate.steps
      .map((step: { run?: string }) => step.run)
      .filter((run: string | undefined) => run?.includes(" build"));

    const tool = readFileSync("tooling/sprites-tokens.ts", "utf8");
    const imported = [...new Set(tool.match(/@remote-opencode\/[a-z-]+/g))];

    expect(imported.length).toBeGreaterThan(0);

    // `<pkg>...` selects the package and its dependencies, so a new one (sprites-api) is built too.
    for (const name of imported) expect(runs.join(" ")).toContain(`"${name}..."`);
  });
});

describe("deploy token", () => {
  const file = () => path.join(mkdtempSync(path.join(os.tmpdir(), "deploy-token-")), "token");

  test("is short-lived and names only the Brain Sprite, with no create or destroy", async () => {
    const mint = deployMint(await value(), 30);

    expect(mint.ttl).toBe("30 minutes");
    expect([...(mint.sprites ?? [])]).toEqual([["brain-one", DEPLOY_ACTIONS]]);
    expect(DEPLOY_ACTIONS).not.toContain("create");
    expect(DEPLOY_ACTIONS).not.toContain("destroy");
    expect(mint.namePrefix).toBeUndefined();
  });

  test("is written only to a new private file, then revoked, refused and removed", async () => {
    const { layer, inspect, revoked } = organisation([sprite("brain-one")]);
    const target = file();

    const mint = deployMint(await value(), 30);

    // One run: the in-memory organisation lives as long as its Layer.
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const minted = yield* mintDeploy(mint, target, inspect);
        const token = readFileSync(target, "utf8");
        const mode = statSync(target).mode & 0o777;
        const revokedBefore = revoked.size;
        const first = yield* revokeDeploy(target, inspect);
        // Revoking again (the always-run step after a failed mint) is a no-op.
        const second = yield* revokeDeploy(target, inspect);

        return { minted, token, mode, revokedBefore, first, second };
      }).pipe(Effect.provide(layer)),
    );

    expect(JSON.stringify(outcome.minted)).not.toContain(outcome.token);
    expect(outcome.mode).toBe(0o600);
    expect(outcome.revokedBefore).toBe(0);
    expect(outcome.first).toEqual({ revoked: "deploy" });
    expect(revoked.has(outcome.token)).toBe(true);
    expect(existsSync(target)).toBe(false);
    expect(outcome.second).toEqual({ revoked: "none" });
    rmSync(path.dirname(target), { recursive: true, force: true });
  });

  test("a token that cannot be written is revoked again, and an existing file is kept", async () => {
    const { layer, inspect, revoked } = organisation([sprite("brain-one")]);
    const target = file();
    writeFileSync(target, "earlier");

    const result = await Effect.runPromise(
      Effect.result(
        mintDeploy(deployMint(await value(), 30), target, inspect).pipe(Effect.provide(layer)),
      ),
    );

    expect(Result.isFailure(result) && result.failure.reason).toContain("could not be created");
    expect(revoked.size).toBe(1);
    expect(readFileSync(target, "utf8")).toBe("earlier");
    rmSync(path.dirname(target), { recursive: true, force: true });
  });

  test("health presents only the deploy token file, validated in one place", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "deploy-token-"));
    const file = path.join(directory, "deploy-token");

    const presented = async (argv: readonly string[], environment: NodeJS.ProcessEnv) => {
      const result = await Effect.runPromise(Effect.result(presentedToken(argv, environment)));

      return Result.isSuccess(result) ? Redacted.value(result.success) : result.failure.reason;
    };

    const root = { SPRITES2_ROOT_TOKEN: "root" };

    expect(await presented(["health"], { ...root })).toContain("absolute path");
    expect(await presented(["health"], { ...root, SPRITES_DEPLOY_TOKEN_FILE: "token" })).toContain(
      "absolute path",
    );
    expect(await presented(["health"], { ...root, SPRITES_DEPLOY_TOKEN_FILE: file })).toBe(
      "SPRITES_DEPLOY_TOKEN_FILE must hold the deploy token",
    );
    writeFileSync(file, "  \n");
    expect(await presented(["health"], { ...root, SPRITES_DEPLOY_TOKEN_FILE: file })).toBe(
      "SPRITES_DEPLOY_TOKEN_FILE must hold the deploy token",
    );
    writeFileSync(file, "deploy-child\n");
    expect(await presented(["health"], { ...root, SPRITES_DEPLOY_TOKEN_FILE: file })).toBe(
      "deploy-child",
    );
    expect(await presented(["status"], { ...root, SPRITES_DEPLOY_TOKEN_FILE: file })).toBe("root");
    expect(await presented(["status"], {})).toContain("is required");
    rmSync(directory, { recursive: true, force: true });
  });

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
