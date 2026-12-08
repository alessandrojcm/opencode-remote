import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, test } from "vite-plus/test";
import { SpriteHolds } from "../src/holds/sprite-holds.ts";
import { TaskHolds } from "../src/holds/task-holds.ts";
import { FakeKeepAwake, fakeKeepAwakeLayer } from "./fake-keep-awake.ts";

/** The keep-awake lease Layer over the in-memory Sprites 2 runtime socket. */
const sprite = SpriteHolds.layerKeepAwakeClient.pipe(Layer.provideMerge(fakeKeepAwakeLayer));

const run = <A, E>(effect: Effect.Effect<A, E, TaskHolds | FakeKeepAwake>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.scoped,
      Effect.provide(TaskHolds.layer().pipe(Layer.provideMerge(sprite))),
      Effect.provide(TestClock.layer()),
    ),
  );

const now = Effect.clockWith((clock) => clock.currentTimeMillis);

/** How long the lease still holds the Sprite (ms), or null when it holds nothing. */
const remaining = Effect.gen(function* () {
  const until = yield* (yield* FakeKeepAwake).until;

  return until === null ? null : until - (yield* now);
});

const turn = (id: string) => ({ kind: "turn", id });

describe("TaskHolds on the Sprites 2 keep-awake lease", () => {
  test("overlapping holds keep one lease to the furthest end, capped at the task expiry", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire(turn("short"), { for: "2 minutes" });

        const one = yield* remaining;

        yield* holds.acquire({ kind: "oauth", id: "state/1" }, { for: "30 minutes" });

        const two = yield* remaining;

        yield* TestClock.adjust("30 seconds");
        yield* holds.acquire(turn("short"), { for: "2 minutes" });

        return { one, two, renewed: yield* remaining };
      }),
    );

    // 2 minutes, then the 30-minute hold capped at the 5-minute task expiry; renewing the short
    // hold 30 s later leaves the furthest end where it was.
    expect(result).toEqual({ one: 120_000, two: 300_000, renewed: 270_000 });
  });

  test("releasing one of two leaves the lease at the other's end; the last release deletes it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;
        const fake = yield* FakeKeepAwake;

        yield* holds.acquire(turn("a"), { for: "1 minute" });
        yield* holds.acquire(turn("b"), { for: "10 minutes" });
        yield* holds.release(turn("b"));

        const afterB = yield* remaining;
        const sent = (yield* fake.requests).length;

        yield* holds.release(turn("never-held"));

        const unchanged = (yield* fake.requests).length === sent;

        yield* holds.release(turn("a"));

        return {
          afterB,
          unchanged,
          afterA: yield* remaining,
          last: (yield* fake.requests).at(-1),
          hosts: new Set((yield* fake.requests).map((line) => line.split(" ")[2])),
        };
      }),
    );

    expect(result).toEqual({
      afterB: 60_000,
      unchanged: true,
      afterA: null,
      last: "DELETE /v1/self/keep-awake sprite",
      hosts: new Set(["sprite"]),
    });
  });

  test("the heartbeat renews a long hold past the task expiry, and it ends at its deadline", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire({ kind: "push", id: "batch" }, { for: "20 minutes" });
        yield* TestClock.adjust("12 minutes");

        const during = yield* remaining;

        yield* TestClock.adjust("9 minutes");

        return { during, after: yield* remaining, owners: (yield* holds.holds).length };
      }),
    );

    expect(result).toEqual({ during: 300_000, after: null, owners: 0 });
  });

  test("work nobody renews expires: the heartbeat drops it and deletes the lease", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;
        const fake = yield* FakeKeepAwake;

        yield* holds.acquire(turn("abandoned"), { for: "3 minutes" });
        yield* TestClock.adjust("3 minutes");

        return {
          owners: (yield* holds.holds).length,
          lease: yield* remaining,
          last: (yield* fake.requests).at(-1),
        };
      }),
    );

    expect(result).toEqual({
      owners: 0,
      lease: null,
      last: "DELETE /v1/self/keep-awake sprite",
    });
  });

  test("a Brain that dies holding work frees the Sprite within one task expiry", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        // The Brain's TaskHolds lives only inside this effect: when it ends, nothing releases
        // the hold and the heartbeat stops, as when the process is killed.
        yield* Effect.gen(function* () {
          const holds = yield* TaskHolds;

          yield* holds.acquire(turn("long"), { for: "1 hour" });
          yield* TestClock.adjust("2 minutes");
        }).pipe(Effect.provide(TaskHolds.layer()));

        const atDeath = yield* remaining;

        yield* TestClock.adjust("4 minutes");

        const beforeBound = yield* remaining;

        yield* TestClock.adjust("1 minute");

        return { atDeath, beforeBound, afterBound: yield* remaining };
      }).pipe(Effect.provide(sprite), Effect.provide(TestClock.layer())),
    );

    // Last renewed by the heartbeat at minute 2 with the 5-minute task expiry.
    expect(result).toEqual({ atDeath: 300_000, beforeBound: 60_000, afterBound: null });
  });
});
