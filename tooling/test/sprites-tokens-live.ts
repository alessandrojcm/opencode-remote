// effect-boundary: opt-in live driver script, run by hand against a disposable Sprites 2 org.
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import {
  SpritesSdk,
  type SpritesError,
  type SpritesSdkInterface,
  type TokenInfo,
} from "@remote-opencode/sprites";
import { Effect, Fiber, Layer, Option, Redacted, Ref, Result, Schedule } from "effect";
import { FetchHttpClient } from "effect/http";
import { readSpritesToken } from "../../brain/src/lifecycle/token-expiry.ts";
import {
  brainMint,
  brainTokenSlot,
  inspectWithPlatform,
  relayMint,
  rotate,
  setup,
  verifyRelay,
  type Settings,
  type TokenSlot,
} from "../sprites-tokens.ts";

/**
 * Ticket 64's live check, run from a developer machine with a Sprites 2 root token in
 * `SPRITES2_TOKEN` (never printed):
 *
 *   mise exec -- fnox --no-daemon exec -- node tooling/test/sprites-tokens-live.ts
 *
 * It creates a Brain-shaped Sprite `s2-t64-<id>-brain`, runs `setup` (org grant, labels, the
 * template `t64sbx-<id>-template`), rotates a Brain child token restricted to `t64sbx-<id>-`
 * into the Brain's token file, checks its denials, forks the template with it and reaches the
 * fork's `sshd` service from the Brain over the grant, rotates the Brain token while a reloading
 * client polls (no failed call), and mints, checks and rotates a proxy-only relay token against
 * the Brain's private URL. Every Sprite, the grant and every minted token are removed, even on
 * failure. Use a disposable organisation: never one holding a real Brain.
 */
const root = process.env.SPRITES2_TOKEN;

if (!root) throw new Error("SPRITES2_TOKEN is required; activate it through fnox");

const id = Math.random().toString(36).slice(2, 7);
const prefix = `s2-t64-${id}`;
const sandboxPrefix = `t64sbx-${id}-`;
const brain = `${prefix}-brain`;
const template = `${sandboxPrefix}template`;
const fork = `${sandboxPrefix}fork`;
const plain = `${prefix}-plain`;

const value: Settings = {
  brain,
  tokenFile: "/home/sprite/t64/sandbox-token",
  sandboxPrefix,
  template,
  grant: `${prefix}-sshd`,
  brainLabel: `${prefix}-b`,
  sandboxLabel: `${prefix}-s`,
  brainMaxSprites: 5,
  ttlDays: 1,
  healthPath: "/healthz",
};

const minted: Redacted.Redacted<string>[] = [];

const platform = (token: Redacted.Redacted<string>) =>
  SpritesSdk.layer(token).pipe(Layer.provide(FetchHttpClient.layer));

/** The root platform, remembering every token it mints so cleanup can revoke them all. */
const rootLayer = Layer.effect(
  SpritesSdk,
  Effect.map(SpritesSdk, (sdk) =>
    SpritesSdk.of({
      ...sdk,
      mintToken: (mint) =>
        sdk.mintToken(mint).pipe(Effect.tap((made) => Effect.sync(() => minted.push(made.token)))),
    }),
  ),
).pipe(Layer.provide(platform(Redacted.make(root))));

const sdk: SpritesSdkInterface = await Effect.runPromise(
  SpritesSdk.pipe(Effect.provide(rootLayer)),
);

const run = <A, E>(effect: Effect.Effect<A, E, SpritesSdk>) =>
  Effect.runPromise(effect.pipe(Effect.provide(Layer.succeed(SpritesSdk, sdk))));

/** As `token` would see the API. */
const as = async (token: Redacted.Redacted<string>) =>
  Effect.runPromise(SpritesSdk.pipe(Effect.provide(platform(token))));

/** A call's outcome as evidence: `ok`, or the API's error code. */
const outcome = async <A>(effect: Effect.Effect<A, SpritesError>) => {
  const result = await Effect.runPromise(Effect.result(effect));

  return Result.isSuccess(result) ? "ok" : `denied:${result.failure.code ?? result.failure.reason}`;
};

/** What a run reports, as JSON per key: plain values and API results, never a credential. */
const evidence = new Map<string, string>();

const note = <A>(key: string, item: A) => evidence.set(key, JSON.stringify(item) ?? "null");

const bash = async (name: string, script: string) => {
  const result = await run(
    Effect.flatMap(SpritesSdk, (each) =>
      each.exec(name, ["bash", "-c", script], { timeout: "5 minutes" }),
    ),
  );

  if (result.exitCode !== 0)
    throw new Error(`${name} exited ${result.exitCode}: ${String(result.stderr).slice(-2000)}`);

  return String(result.stdout).trim();
};

/** The HTTP status of `url` with `token` as bearer; redirects are not followed. */
const status = async (url: string, token?: Redacted.Redacted<string>) =>
  (
    await fetch(url, {
      redirect: "manual",
      headers: token ? { Authorization: `Bearer ${Redacted.value(token)}` } : {},
    })
  ).status;

const retry = async <A>(attempt: () => Promise<A>, accept: (value: A) => boolean, tries = 30) => {
  let last = await attempt();

  for (let i = 1; i < tries && !accept(last); i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    last = await attempt();
  }

  return last;
};

/** Status and API error code (never the message) of `init` against the REST API as `token`. */
const raw = async (token: Redacted.Redacted<string>, route: string, init: RequestInit = {}) => {
  const response = await fetch(`https://api.sprites.dev/v1${route}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${Redacted.value(token)}`,
      "Content-Type": "application/json",
    },
  });

  const text = await response.text();

  const code =
    /"code"\s*:\s*"([a-z_:]+)"/.exec(text)?.[1] ?? /"error"\s*:\s*"([a-z_:]+)"/.exec(text)?.[1];

  return code ? `${response.status} ${code}` : `${response.status}`;
};

/** The Brain token's denials, as HTTP statuses and codes. */
const rawDenials = async (token: Redacted.Redacted<string>) => ({
  createWrongPrefix: await raw(token, "/sprites", {
    method: "POST",
    body: JSON.stringify({ name: `${prefix}-outside` }),
  }),
  createWithLabel: await raw(token, "/sprites", {
    method: "POST",
    body: JSON.stringify({ name: `${sandboxPrefix}labelled`, labels: [value.sandboxLabel] }),
  }),
  getBrain: await raw(token, `/sprites/${brain}`),
  execOnBrain: await raw(token, `/sprites/${brain}/exec?cmd=true`, { method: "POST" }),
  destroyBrain: await raw(token, `/sprites/${brain}`, { method: "DELETE" }),
  labelTemplate: await raw(token, `/sprites/${template}`, {
    method: "PUT",
    body: JSON.stringify({ labels: [value.sandboxLabel, "extra"] }),
  }),
  createGrant: await raw(token, "/service-grants", {
    method: "POST",
    body: JSON.stringify({
      id: `${prefix}-sneaky`,
      service_name: "sshd",
      source: { labels_all: [value.brainLabel] },
      target: { labels_all: ["anything"] },
    }),
  }),
  mintChild: await raw(token, "/tokens", {
    method: "POST",
    body: JSON.stringify({ ttl: 600, name_prefix: sandboxPrefix }),
  }),
});

const local = mkdtempSync(path.join(tmpdir(), "t64-live-"));
let failure: unknown;

try {
  console.log(`T64_RESOURCES=${prefix}-* ${sandboxPrefix}*`);

  // The Brain and a plain (unlabelled) Sprite, each with a 200 at /healthz and on :2222.
  await run(sdk.create(brain, []));
  await run(sdk.create(plain, []));

  for (const name of [brain, plain]) {
    await bash(name, "mkdir -p ~/www ~/t64 && echo ok > ~/www/healthz");
    await run(
      sdk.putService(name, "web", {
        endpoint: { port: 8080, protocol: "http" },
        process: { argv: ["python3", "-m", "http.server", "8080", "-d", "/home/sprite/www"] },
      }),
    );
  }

  await run(
    sdk.putService(plain, "sshd", {
      endpoint: { port: 2222, protocol: "tcp" },
      process: { argv: ["python3", "-m", "http.server", "2222", "-d", "/home/sprite/www"] },
    }),
  );

  // One-time root setup, twice: the second run changes nothing.
  note("setup.first", await run(setup(value)));
  note("setup.second", await run(setup(value)));
  note("brainLabels", (await run(sdk.get(brain))).labels);
  note("templateLabels", (await run(sdk.get(template))).labels);

  // The template: a stand-in sshd (an HTTP listener on 2222) as a TCP service, checkpointed.
  await bash(template, "mkdir -p ~/www && echo ok > ~/www/healthz");
  await run(
    sdk.putService(template, "sshd", {
      endpoint: { port: 2222, protocol: "tcp" },
      process: { argv: ["python3", "-m", "http.server", "2222", "-d", "/home/sprite/www"] },
    }),
  );
  await run(sdk.checkpoint(template, "t64", "ticket 64 template"));

  // The Brain's child, rotated into its token file by root exec with the token as stdin.
  const brainSlot = await run(brainTokenSlot(value));
  note(
    "rotateBrain.first",
    await run(rotate(brainMint(value), brainSlot, inspectWithPlatform, undefined, "2 seconds")),
  );
  note("tokenFileMode", await bash(brain, `stat -c %a ${value.tokenFile}`));

  const brainToken = Option.getOrThrow(await run(brainSlot.current));
  const brainSdk = await as(brainToken);
  const self: TokenInfo = await Effect.runPromise(brainSdk.tokenSelf());

  note("brainSelf", {
    format: self.format,
    maxSprites: self.maxSprites,
    spritesCreated: self.spritesCreated,
    maxChildTtlSeconds: self.maxChildTtlSeconds,
    expiresAt: self.expiresAt,
  });

  note("brainDenials", {
    createWrongPrefix: await outcome(brainSdk.create(`${prefix}-outside`, [])),
    execOnBrain: await outcome(brainSdk.exec(brain, ["true"])),
    getBrain: await outcome(brainSdk.get(brain)),
    destroyBrain: await outcome(brainSdk.destroy(brain)),
    chooseLabel: await outcome(brainSdk.create(`${sandboxPrefix}labelled`, [value.sandboxLabel])),
    labelTemplate: await outcome(brainSdk.setLabels(template, [value.sandboxLabel, "extra"])),
    createGrant: await outcome(
      brainSdk.createGrant({
        scope: "org",
        id: `${prefix}-sneaky`,
        service: "sshd",
        sourceLabels: [value.brainLabel],
        targetLabels: ["anything"],
      }),
    ),
    mintChild: await outcome(brainSdk.mintToken({ ttl: "1 hour", namePrefix: sandboxPrefix })),
  });
  note("brainDenialsHttp", await rawDenials(brainToken));
  note(
    "brainList",
    (await Effect.runPromise(brainSdk.list(""))).map((each) => each.name),
  );

  // The Brain token forks the labelled template; the fork inherits the label.
  const forked = await Effect.runPromise(brainSdk.fork(template, "t64", fork));
  note("forkLabels", forked.labels);
  note("brainSelfAfterFork", (await Effect.runPromise(brainSdk.tokenSelf())).spritesCreated);

  // From the Brain, over the internal network: the fork through the grant, the plain one not.
  const reach = (name: string) =>
    bash(
      brain,
      `curl -sS -m 10 -o /dev/null -w '%{http_code}' http://sshd--${name}.sprite.internal:2222/healthz || true`,
    );

  note(
    "reachFork",
    await retry(
      () => reach(fork),
      (code) => code === "200",
    ),
  );
  note("reachPlain", await reach(plain));

  // Rotation without downtime: a client reading the token file before every call polls
  // `tokens/self` while the token is rotated, and no call fails.
  const tokenFile = path.join(local, "brain-token");
  writeFileSync(tokenFile, "", { mode: 0o600 });

  const localSlot: TokenSlot = {
    name: "brain (local file)",
    current: Effect.sync(() =>
      Option.liftPredicate(
        Redacted.make(readFileSync(tokenFile, "utf8").trim()),
        (token) => Redacted.value(token) !== "",
      ),
    ),
    install: (token) =>
      Effect.sync(() => {
        writeFileSync(`${tokenFile}.pending`, Redacted.value(token), { mode: 0o600 });
        renameSync(`${tokenFile}.pending`, tokenFile);
      }),
  };

  await run(rotate(brainMint(value), localSlot, inspectWithPlatform, undefined, "0 millis"));

  const reloading = await Effect.runPromise(
    SpritesSdk.pipe(
      Effect.provide(
        SpritesSdk.layerReloading(
          readSpritesToken(tokenFile).pipe(Effect.provide(NodeFileSystem.layer)),
        ).pipe(Layer.provide(FetchHttpClient.layer)),
      ),
    ),
  );

  const polled = await Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make({
        ok: 0,
        failed: Array.of<string>(),
        ids: new Set<string>(),
      });

      const poll = reloading.tokenSelf().pipe(
        Effect.result,
        Effect.flatMap((result) =>
          Ref.update(calls, (each) =>
            Result.isSuccess(result)
              ? { ...each, ok: each.ok + 1, ids: new Set([...each.ids, result.success.id]) }
              : {
                  ...each,
                  failed: [...each.failed, result.failure.code ?? result.failure.reason],
                },
          ),
        ),
        Effect.repeat(Schedule.spaced("200 millis")),
        Effect.forkChild,
      );

      const fiber = yield* poll;

      yield* Effect.sleep("2 seconds");

      const rotated = yield* rotate(
        brainMint(value),
        localSlot,
        inspectWithPlatform,
        undefined,
        "5 seconds",
      ).pipe(Effect.provide(Layer.succeed(SpritesSdk, sdk)));

      yield* Effect.sleep("3 seconds");
      yield* Fiber.interrupt(fiber);

      const counted = yield* Ref.get(calls);

      return { rotated, ok: counted.ok, failed: counted.failed, distinctTokens: counted.ids.size };
    }),
  );

  note("zeroDowntime", polled);

  // The Brain's own file, rotated again: the old token is revoked and refused.
  note(
    "rotateBrain.second",
    await run(rotate(brainMint(value), brainSlot, inspectWithPlatform, undefined, "2 seconds")),
  );
  note("oldBrainTokenSelf", await raw(brainToken, "/tokens/self"));

  // The relay: proxy-only on the Brain.
  const relayHeld = Ref.makeUnsafe(Option.none<Redacted.Redacted<string>>());

  const relaySlot: TokenSlot = {
    name: "relay",
    current: Ref.get(relayHeld),
    install: (token) => Ref.set(relayHeld, Option.some(token)),
  };

  note(
    "rotateRelay.first",
    await run(
      rotate(relayMint(value), relaySlot, inspectWithPlatform, verifyRelay(value), "2 seconds"),
    ),
  );

  const relay = Option.getOrThrow(await Effect.runPromise(Ref.get(relayHeld)));
  const relaySdk = await as(relay);
  const brainUrl = (await run(sdk.get(brain))).url ?? "";
  const plainUrl = (await run(sdk.get(plain))).url ?? "";

  note("relay", {
    brainHealthz: await status(new URL("/healthz", brainUrl).href, relay),
    brainWithoutToken: await status(new URL("/healthz", brainUrl).href),
    otherSpriteUrl: await status(new URL("/healthz", plainUrl).href, relay),
    execOnBrain: await outcome(relaySdk.exec(brain, ["true"])),
    getBrain: await outcome(relaySdk.get(brain)),
    execOnBrainHttp: await raw(relay, `/sprites/${brain}/exec?cmd=true`, { method: "POST" }),
    getBrainHttp: await raw(relay, `/sprites/${brain}`),
  });

  note(
    "rotateRelay.second",
    await run(
      rotate(relayMint(value), relaySlot, inspectWithPlatform, verifyRelay(value), "2 seconds"),
    ),
  );
  note("oldRelayBrainHealthz", await status(new URL("/healthz", brainUrl).href, relay));
  note("oldRelayTokenSelf", await raw(relay, "/tokens/self"));
} catch (error) {
  failure = error;
  console.error("T64_FAILED", error instanceof Error ? `${error.name}: ${error.message}` : "error");
} finally {
  const cleanup = async (label: string, effect: Effect.Effect<unknown, SpritesError>) => {
    const result = await Effect.runPromise(Effect.result(effect));

    note(`cleanup.${label}`, Result.isFailure(result) ? (result.failure.code ?? "error") : "ok");
  };

  for (const name of [fork, template, plain, brain]) await cleanup(name, sdk.destroy(name));

  // Only present if a denial failed to deny.
  for (const name of [`${prefix}-outside`, `${sandboxPrefix}labelled`])
    if (Option.isSome(await Effect.runPromise(Effect.option(sdk.get(name)))))
      await cleanup(name, sdk.destroy(name));

  await cleanup(
    "grant",
    sdk.deleteGrant({ id: value.grant, service: "sshd", scope: "org", cluster: null }),
  );

  let revoked = 0;

  for (const token of minted) {
    const result = await Effect.runPromise(Effect.result(sdk.revokeToken(token)));

    if (Result.isSuccess(result)) revoked++;
  }

  const stillValid = await Promise.all(
    minted.map(async (token) =>
      Result.isSuccess(await Effect.runPromise(Effect.result(inspectWithPlatform(token)))),
    ),
  );

  note("cleanup.tokens", {
    minted: minted.length,
    revokedNow: revoked,
    stillValid: stillValid.filter(Boolean).length,
  });
  note("leftSprites", [
    ...(await run(sdk.list(prefix))).map((each) => each.name),
    ...(await run(sdk.list(sandboxPrefix))).map((each) => each.name),
  ]);
  note(
    "leftGrants",
    (await run(sdk.listGrants({ scope: "org" })))
      .filter((each) => each.id.startsWith(prefix))
      .map((each) => each.id),
  );
  rmSync(local, { recursive: true, force: true });

  console.log(`T64_EVIDENCE={${[...evidence].map(([key, json]) => `"${key}":${json}`).join(",")}}`);

  if (failure) process.exitCode = 1;
}
