import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { SpriteTasks } from "../src/holds/sprite-tasks.ts";
import { fakeTasksApi } from "./fake-tasks-api.ts";

const directory = mkdtempSync(path.join(tmpdir(), "sprite-tasks-"));
const socket = path.join(directory, "api.sock");
const api = fakeTasksApi(socket);
let server: Server | undefined;

beforeAll(async () => {
  await api.listen();
  server = api.server;
});

afterAll(() => {
  server?.close();
  rmSync(directory, { recursive: true, force: true });
});

function contract(name: string, layer: () => Layer.Layer<SpriteTasks>) {
  describe(`SpriteTasks: ${name}`, () => {
    const run = <A, E>(effect: Effect.Effect<A, E, SpriteTasks>) =>
      Effect.runPromise(effect.pipe(Effect.provide(layer())));

    test("an upserted task is listed until it is removed", async () => {
      const names = await run(
        Effect.gen(function* () {
          const tasks = yield* SpriteTasks;

          yield* tasks.upsert("brain-turn-a", "5 minutes");
          yield* tasks.upsert("brain-turn-a", "5 minutes");
          yield* tasks.upsert("brain-oauth-b", "30 seconds");

          const held = (yield* tasks.list).map((task) => task.name).sort();

          yield* tasks.remove("brain-turn-a");

          return { held, after: (yield* tasks.list).map((task) => task.name) };
        }),
      );

      expect(names).toEqual({ held: ["brain-oauth-b", "brain-turn-a"], after: ["brain-oauth-b"] });

      await run(Effect.flatMap(SpriteTasks, (tasks) => tasks.remove("brain-oauth-b")));
    });

    test("rejects task names outside the Sprite Tasks API alphabet", async () => {
      const error = await run(
        Effect.flatMap(SpriteTasks, (tasks) => tasks.upsert("brain_turn_B", "1 minute")).pipe(
          Effect.flip,
        ),
      );

      expect(error._tag).toBe("SpriteTaskError");
    });

    test("removing a task that is gone succeeds", async () => {
      await expect(
        run(Effect.flatMap(SpriteTasks, (tasks) => tasks.remove("never-held"))),
      ).resolves.toBeUndefined();
    });

    test("expiry is capped at the runtime's one hour", async () => {
      const expires = await run(
        Effect.gen(function* () {
          const tasks = yield* SpriteTasks;

          yield* tasks.upsert("long", "3 hours");

          const [task] = yield* tasks.list;

          yield* tasks.remove("long");

          return task ? Date.parse(task.expiresAt) : 0;
        }),
      );

      expect(expires - Date.now()).toBeLessThanOrEqual(3_600_000);
      expect(expires - Date.now()).toBeGreaterThan(3_500_000);
    });
  });
}

contract("unix socket", () => SpriteTasks.layer(socket));

contract("memory", () => SpriteTasks.layerMemory);

describe("SpriteTasks: unix socket specifics", () => {
  test("speaks to the virtual host sprite and sends whole seconds", async () => {
    const before = api.requests.length;

    await Effect.runPromise(
      Effect.flatMap(SpriteTasks, (tasks) =>
        tasks.upsert("x", "1500 millis").pipe(Effect.andThen(tasks.remove("x"))),
      ).pipe(Effect.provide(SpriteTasks.layer(socket))),
    );

    expect(api.requests.slice(before)).toEqual([
      "PUT /v1/tasks/x sprite",
      "DELETE /v1/tasks/x sprite",
    ]);
  });

  test("a socket that does not answer is a SpriteTaskError", async () => {
    const error = await Effect.runPromise(
      Effect.flatMap(SpriteTasks, (tasks) => tasks.upsert("x", "1 minute")).pipe(
        Effect.flip,
        Effect.provide(SpriteTasks.layer(path.join(directory, "missing.sock"))),
      ),
    );

    expect(error._tag).toBe("SpriteTaskError");
  });
});
