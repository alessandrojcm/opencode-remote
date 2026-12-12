import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Sprites, SpritesError, SpritesSdk, type TokenInfo } from "@remote-opencode/sprites";
import { Effect, Fiber, Layer, Redacted, Ref, Result } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, test } from "vite-plus/test";
import {
  readSpritesToken,
  tokenExpiryWarning,
  watchTokenExpiry,
} from "../src/lifecycle/token-expiry.ts";

const DAY = 86_400_000;
const now = Date.parse("2026-12-08T12:00:00.000Z");

describe("tokenExpiryWarning", () => {
  test("is silent for an unbounded token or one more than 30 days out", () => {
    expect(tokenExpiryWarning(null, now)).toBeUndefined();
    expect(tokenExpiryWarning(new Date(now + 31 * DAY).toISOString(), now)).toBeUndefined();
  });

  test("warns within 30 days, after expiry, and on an unreadable expiry", () => {
    expect(tokenExpiryWarning(new Date(now + 29 * DAY).toISOString(), now)).toContain("expires at");
    expect(tokenExpiryWarning(new Date(now - DAY).toISOString(), now)).toContain("expired at");
    expect(tokenExpiryWarning("soon", now)).toContain("unreadable");
  });
});

/** `Sprites` over the in-memory organisation, answering `tokenSelf` with `self`. */
const spritesAnswering = (self: Effect.Effect<TokenInfo, SpritesError>) =>
  Layer.effect(
    Sprites,
    Effect.map(Sprites, (sprites) => Sprites.of({ ...sprites, tokenSelf: () => self })),
  ).pipe(
    Layer.provide(Sprites.layerWithSdk({ prefix: "sbx-" })),
    Layer.provide(SpritesSdk.layerTest()),
  );

const info = (expiresAt: string | null): TokenInfo => ({
  id: "child",
  format: "macaroon",
  maxChildTtlSeconds: 0,
  spritesCreated: 3,
  maxSprites: 200,
  expiresAt,
});

/** Runs the watcher once (its first check) at the fixed `now` and reads the warning it set. */
const firstCheck = (self: Effect.Effect<TokenInfo, SpritesError>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(now);

      const warning = yield* Ref.make<string | undefined>("stale");
      const fiber = yield* Effect.forkChild(watchTokenExpiry(warning, "1 hour"));

      yield* TestClock.adjust("1 second");
      yield* Fiber.interrupt(fiber);

      return yield* Ref.get(warning);
    }).pipe(Effect.provide(spritesAnswering(self)), Effect.provide(TestClock.layer())),
  );

describe("watchTokenExpiry", () => {
  test("records a warning for a token about to expire and clears it for a healthy one", async () => {
    expect(await firstCheck(Effect.succeed(info(new Date(now + 10 * DAY).toISOString())))).toBe(
      "The Brain's Sprites token expires at 2026-12-18T12:00:00.000Z; run the Deploy workflow to renew it",
    );
    expect(
      await firstCheck(Effect.succeed(info(new Date(now + 90 * DAY).toISOString()))),
    ).toBeUndefined();
  });

  test("records that the token could not be checked, without its code in the warning", async () => {
    expect(
      await firstCheck(Effect.fail(new SpritesError({ reason: "upstream", code: "unauthorized" }))),
    ).toBe("The Brain's Sprites token could not be checked");
  });
});

describe("readSpritesToken", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "token-expiry-"));

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const read = (file: string) =>
    Effect.runPromise(
      Effect.result(readSpritesToken(file)).pipe(Effect.provide(NodeFileSystem.layer)),
    );

  test("reads the current file each time, trimmed and redacted", async () => {
    const file = path.join(directory, "token");

    writeFileSync(file, "first\n");
    const first = await read(file);

    writeFileSync(file, "second\n");
    const second = await read(file);

    expect(Result.isSuccess(first) && Redacted.value(first.success)).toBe("first");
    expect(Result.isSuccess(second) && Redacted.value(second.success)).toBe("second");
  });

  test("fails without the value for a missing or empty file", async () => {
    const empty = path.join(directory, "empty");

    writeFileSync(empty, "\n");

    for (const result of [await read(empty), await read(path.join(directory, "missing"))])
      expect(Result.isFailure(result) && result.failure.reason).toBe("invalid");
  });
});
