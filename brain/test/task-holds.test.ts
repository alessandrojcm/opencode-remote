import { Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, test } from "vite-plus/test";
import { SpriteTasks, SpriteTaskError } from "../src/holds/sprite-tasks.ts";
import { TaskHolds, taskName } from "../src/holds/task-holds.ts";

const holdsLayer = (tasks: Layer.Layer<SpriteTasks> = SpriteTasks.layerMemory) =>
  TaskHolds.layer().pipe(Layer.provideMerge(tasks));

const run = <A, E>(
  effect: Effect.Effect<A, E, TaskHolds | SpriteTasks>,
  tasks?: Layer.Layer<SpriteTasks>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.scoped,
      Effect.provide(holdsLayer(tasks)),
      Effect.provide(TestClock.layer()),
    ),
  );

const spriteTasks = Effect.flatMap(SpriteTasks, (tasks) => tasks.list).pipe(
  Effect.map((list) => list.map((task) => task.name).sort()),
);

const owners = Effect.flatMap(TaskHolds, (holds) => holds.holds).pipe(
  Effect.map((list) => list.map((hold) => `${hold.owner.kind}:${hold.owner.id}`).sort()),
);

const turn = (id: string) => ({ kind: "turn", id });

describe("TaskHolds", () => {
  test("turn Session IDs produce task names accepted by the Sprite Tasks API", () => {
    expect(taskName(turn("ses_1Ab2Cd3"))).toMatch(/^brain-turn-[a-z0-9-]+$/);
  });

  test("each owner holds its own Sprite Task; releasing one leaves the others", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire(turn("ses_1"), { for: "5 minutes" });
        yield* holds.acquire(
          { kind: "oauth", id: "state/1" },
          { for: "10 minutes", purpose: "MCP login" },
        );
        yield* holds.acquire({ kind: "lifecycle", id: "/projects/o/a" }, { for: "2 minutes" });

        const before = yield* spriteTasks;

        yield* holds.release(turn("ses_1"));
        yield* holds.release(turn("never-held"));

        return { before, after: yield* spriteTasks, owners: yield* owners };
      }),
    );

    const lifecycle = taskName({ kind: "lifecycle", id: "/projects/o/a" });
    const oauth = taskName({ kind: "oauth", id: "state/1" });

    expect(result.before).toEqual([lifecycle, oauth, taskName(turn("ses_1"))].sort());
    expect(result.after).toEqual([lifecycle, oauth].sort());
    expect(result.owners).toEqual(["lifecycle:/projects/o/a", "oauth:state/1"]);
  });

  test("work nobody renews expires on its own; renewed work stays held", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire(turn("abandoned"), { for: "3 minutes" });
        yield* holds.acquire(turn("renewed"), { for: "3 minutes" });

        for (let minute = 0; minute < 4; minute++) {
          yield* TestClock.adjust("1 minute");
          yield* holds.acquire(turn("renewed"), { for: "3 minutes" });
        }

        return { owners: yield* owners, tasks: yield* spriteTasks };
      }),
    );

    expect(result.owners).toEqual(["turn:renewed"]);
    expect(result.tasks).toEqual(["brain-turn-renewed"]);
  });

  test("the heartbeat keeps a long hold's Sprite Task alive past the task expiry", async () => {
    const tasks = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire({ kind: "push", id: "batch" }, { for: "20 minutes" });
        yield* TestClock.adjust("12 minutes");

        const during = yield* spriteTasks;

        yield* TestClock.adjust("9 minutes");

        return { during, after: yield* spriteTasks };
      }),
    );

    expect(tasks).toEqual({ during: ["brain-push-batch"], after: [] });
  });

  test("a Sprite Task never outlives its hold's own end", async () => {
    const expiry = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire(turn("short"), { for: "30 seconds" });

        const [task] = yield* Effect.flatMap(SpriteTasks, (sprite) => sprite.list);
        const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);

        return task ? Date.parse(task.expiresAt) - now : 0;
      }),
    );

    expect(expiry).toBe(30_000);
  });

  test("many concurrent consumers end with exactly the holds they kept", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;
        const ids = Array.from({ length: 30 }, (_, index) => `ses_${index}`);

        yield* Effect.forEach(ids, (id) => holds.acquire(turn(id), { for: "5 minutes" }), {
          concurrency: "unbounded",
          discard: true,
        });

        // Odd IDs release while even IDs renew, all at once.
        yield* Effect.forEach(
          ids,
          (id, index) =>
            index % 2 ? holds.release(turn(id)) : holds.acquire(turn(id), { for: "5 minutes" }),
          { concurrency: "unbounded", discard: true },
        );

        return { owners: yield* owners, tasks: yield* spriteTasks };
      }),
    );

    const kept = Array.from({ length: 15 }, (_, index) => `ses_${index * 2}`);

    expect(result.owners).toEqual(kept.map((id) => `turn:${id}`).sort());
    expect(result.tasks).toEqual(kept.map((id) => taskName(turn(id))).sort());
  });

  test("a scoped hold renews while its scope is open and ends with it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        const fiber = yield* holds
          .scoped({ kind: "lifecycle", id: "reset" }, { for: "3 minutes" })
          .pipe(Effect.andThen(Effect.never), Effect.scoped, Effect.forkChild);

        yield* TestClock.adjust("10 minutes");

        const during = yield* owners;

        yield* Fiber.interrupt(fiber);

        return { during, after: yield* owners, tasks: yield* spriteTasks };
      }),
    );

    expect(result).toEqual({ during: ["lifecycle:reset"], after: [], tasks: [] });
  });

  const failing = (times: number) =>
    Layer.effect(
      SpriteTasks,
      Effect.gen(function* () {
        const memory = yield* SpriteTasks;
        const failures = yield* Ref.make(times);

        return SpriteTasks.of({
          ...memory,
          upsert: (name, expire) =>
            Ref.getAndUpdate(failures, (left) => left - 1).pipe(
              Effect.flatMap((left) =>
                left > 0
                  ? Effect.fail(new SpriteTaskError({ operation: "PUT", detail: "socket down" }))
                  : memory.upsert(name, expire),
              ),
            ),
        });
      }),
    ).pipe(Layer.provide(SpriteTasks.layerMemory));

  test("a briefly failing Tasks API is retried at once", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        const acquiring = yield* holds
          .acquire(turn("ses_1"), { for: "5 minutes" })
          .pipe(Effect.forkChild);

        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(acquiring);

        return yield* spriteTasks;
      }),
      failing(2),
    );

    expect(result).toEqual([taskName(turn("ses_1"))]);
  });

  test("a Tasks API that stays down keeps the hold and retries on the next heartbeat", async () => {
    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        const acquiring = yield* holds
          .acquire(turn("ses_1"), { for: "5 minutes" })
          .pipe(Effect.forkChild);

        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(acquiring);

        const before = yield* spriteTasks;

        yield* TestClock.adjust("1 minute");

        return { before, after: yield* spriteTasks, owners: yield* owners };
      }),
      failing(4),
    );

    expect(result).toEqual({
      before: [],
      after: [taskName(turn("ses_1"))],
      owners: ["turn:ses_1"],
    });
  });

  test("owners whose IDs only differ in unsafe characters hold separate Tasks", async () => {
    const slash = { kind: "oauth", id: "a/b" };
    const underscore = { kind: "oauth", id: "a_b" };

    const result = await run(
      Effect.gen(function* () {
        const holds = yield* TaskHolds;

        yield* holds.acquire(slash, { for: "5 minutes" });
        yield* holds.acquire(underscore, { for: "5 minutes" });
        yield* holds.release(slash);

        return { names: [taskName(slash), taskName(underscore)], tasks: yield* spriteTasks };
      }),
    );

    expect(new Set(result.names).size).toBe(2);
    expect(result.tasks).toEqual([taskName(underscore)]);
  });
});
