import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { SpriteHolds } from "../src/holds/sprite-holds.ts";
import { fakeKeepAwakeLayer } from "./fake-keep-awake.ts";

const directory = mkdtempSync(path.join(tmpdir(), "sprite-holds-"));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function contract(name: string, layer: () => Layer.Layer<SpriteHolds>) {
  describe(`SpriteHolds: ${name}`, () => {
    const run = <A, E>(effect: Effect.Effect<A, E, SpriteHolds>) =>
      Effect.runPromise(effect.pipe(Effect.provide(layer())));

    test("a held name is listed until it is released", async () => {
      const names = await run(
        Effect.gen(function* () {
          const tasks = yield* SpriteHolds;

          yield* tasks.hold("brain-turn-a", "5 minutes");
          yield* tasks.hold("brain-turn-a", "5 minutes");
          yield* tasks.hold("brain-oauth-b", "30 seconds");

          const held = (yield* tasks.list).map((task) => task.name).sort();

          yield* tasks.release("brain-turn-a");

          return { held, after: (yield* tasks.list).map((task) => task.name) };
        }),
      );

      expect(names).toEqual({ held: ["brain-oauth-b", "brain-turn-a"], after: ["brain-oauth-b"] });

      await run(Effect.flatMap(SpriteHolds, (tasks) => tasks.release("brain-oauth-b")));
    });

    test("rejects hold names outside the lowercase, number and dash alphabet", async () => {
      const error = await run(
        Effect.flatMap(SpriteHolds, (tasks) => tasks.hold("brain_turn_B", "1 minute")).pipe(
          Effect.flip,
        ),
      );

      expect(error._tag).toBe("SpriteHoldError");
    });

    test("releasing a hold that is gone succeeds", async () => {
      await expect(
        run(Effect.flatMap(SpriteHolds, (tasks) => tasks.release("never-held"))),
      ).resolves.toBeUndefined();
    });

    test("expiry is capped at the runtime's one hour", async () => {
      const expires = await run(
        Effect.gen(function* () {
          const tasks = yield* SpriteHolds;

          yield* tasks.hold("long", "3 hours");

          const [task] = yield* tasks.list;

          yield* tasks.release("long");

          return task ? Date.parse(task.expiresAt) : 0;
        }),
      );

      expect(expires - Date.now()).toBeLessThanOrEqual(3_600_000);
      expect(expires - Date.now()).toBeGreaterThan(3_500_000);
    });
  });
}

contract("memory", () => SpriteHolds.layerMemory);

contract("keep-awake lease on the in-memory socket", () =>
  SpriteHolds.layerKeepAwakeClient.pipe(Layer.provide(fakeKeepAwakeLayer)),
);

describe("SpriteHolds: keep-awake on the runtime socket", () => {
  test("a socket that does not answer is a SpriteHoldError", async () => {
    const error = await Effect.runPromise(
      Effect.flatMap(SpriteHolds, (holds) => holds.hold("x", "1 minute")).pipe(
        Effect.flip,
        Effect.provide(SpriteHolds.layerKeepAwake(path.join(directory, "missing.sock"))),
      ),
    );

    expect(error._tag).toBe("SpriteHoldError");
  });
});
