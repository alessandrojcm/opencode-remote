import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Context, Effect, Fiber, Layer, Stream, SubscriptionRef, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { agentFileBackendWith, resubscribeChanges } from "../src/files/agent.ts";
import { SandboxFileBackend, type WatchChange } from "../src/files/sandbox-files.ts";
import { SandboxFsAgent } from "../src/files/sandbox-fs-agent.ts";
import { agentPackage, LocalTransports } from "./files.ts";

/** Agent launches and closed agent connections, counted by `countingAgent`. */
class AgentCounts extends Context.Service<
  AgentCounts,
  {
    readonly launched: SubscriptionRef.SubscriptionRef<number>;
    readonly closed: SubscriptionRef.SubscriptionRef<number>;
  }
>()("test/AgentCounts") {}

/** The real agent over the local transport, counting launches and closes. */
const countingAgent = Layer.effect(
  SandboxFsAgent,
  Effect.gen(function* () {
    const agent = yield* SandboxFsAgent;
    const counts = yield* AgentCounts;

    return SandboxFsAgent.of({
      install: agent.install,
      launch: (sandbox, options) =>
        Effect.gen(function* () {
          // Registered first, so it runs after the agent's own finalizers.
          yield* Effect.addFinalizer(() => SubscriptionRef.update(counts.closed, (n) => n + 1));

          const handle = yield* agent.launch(sandbox, options);

          yield* SubscriptionRef.update(counts.launched, (n) => n + 1);

          return handle;
        }),
    });
  }),
).pipe(Layer.provide(SandboxFsAgent.layer(agentPackage)));

const counts = Layer.effect(
  AgentCounts,
  Effect.gen(function* () {
    return AgentCounts.of({
      launched: yield* SubscriptionRef.make(0),
      closed: yield* SubscriptionRef.make(0),
    });
  }),
);

const backend = agentFileBackendWith({ idleTimeToLive: "30 seconds" }).pipe(
  Layer.provide(countingAgent),
  Layer.provideMerge(counts),
  Layer.provide(LocalTransports),
);

const run = <A, E>(effect: Effect.Effect<A, E, SandboxFileBackend | AgentCounts | Scope.Scope>) =>
  Effect.runPromise(
    effect.pipe(Effect.scoped, Effect.provide(backend), Effect.provide(TestClock.layer())),
  );

/** Waits (in real time: the agent is a real process) until `ref` reaches `n`. */
const reach = (ref: SubscriptionRef.SubscriptionRef<number>, n: number) =>
  SubscriptionRef.changes(ref).pipe(
    Stream.filter((value) => value >= n),
    Stream.runHead,
  );

const record = (
  changes: SubscriptionRef.SubscriptionRef<readonly WatchChange[]>,
  change: WatchChange,
) => SubscriptionRef.update(changes, (seen) => [...seen, change]);

/** Waits until `changes` holds at least `n` changes. */
const seenAtLeast = (changes: SubscriptionRef.SubscriptionRef<readonly WatchChange[]>, n: number) =>
  SubscriptionRef.changes(changes).pipe(
    Stream.filter((seen) => seen.length >= n),
    Stream.runHead,
  );

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function root() {
  const created = mkdtempSync(path.join(tmpdir(), "agent-idle-"));

  roots.push(created);

  return created;
}

const pause = (ms: number) =>
  Effect.promise(() => new Promise((resolve) => setTimeout(resolve, ms)));

const settle = pause(300);

/**
 * Advances fake time a second at a time, letting the real agent answer in between: the RPC
 * client's ping runs on the same clock, and one long jump would time it out.
 */
const advance = (seconds: number) =>
  Effect.forEach(
    Array.from({ length: seconds }),
    () => Effect.andThen(TestClock.adjust("1 second"), pause(20)),
    { discard: true },
  );

describe("agent file backend idle close", () => {
  test("closes a Sandbox's connection after the idle time and reopens it on the next call", async () => {
    const directory = root();

    const result = await run(
      Effect.gen(function* () {
        const files = (yield* SandboxFileBackend)("sbx");
        const { launched, closed } = yield* AgentCounts;

        yield* files.exists(directory);
        yield* advance(29);
        // A call inside the idle time reuses the connection and restarts the idle time.
        yield* files.exists(directory);
        yield* advance(29);
        yield* settle;

        const beforeIdle = {
          launched: yield* SubscriptionRef.get(launched),
          closed: yield* SubscriptionRef.get(closed),
        };

        yield* advance(2);
        yield* reach(closed, 1);

        const afterIdle = yield* SubscriptionRef.get(launched);
        const exists = yield* files.exists(directory);

        return {
          beforeIdle,
          afterIdle,
          exists,
          relaunched: yield* SubscriptionRef.get(launched),
        };
      }),
    );

    expect(result).toEqual({
      beforeIdle: { launched: 1, closed: 0 },
      afterIdle: 1,
      exists: true,
      relaunched: 2,
    });
  });

  test("a watch does not hold the connection, and resubscribes on the next one", async () => {
    const directory = root();
    const watched = path.join(directory, "AGENTS.md");

    const result = await run(
      Effect.gen(function* () {
        const files = (yield* SandboxFileBackend)("sbx");
        const { launched, closed } = yield* AgentCounts;
        const changes = yield* SubscriptionRef.make<readonly WatchChange[]>([]);

        const fiber = yield* files
          .watchTarget({ target: directory, type: "entries", names: ["AGENTS.md"] })
          .pipe(
            Stream.runForEach((change) => record(changes, change)),
            Effect.forkScoped,
          );

        const atLeast = (n: number) => seenAtLeast(changes, n);

        // Subscribing opens the connection, and the watch runs on it.
        yield* reach(launched, 1);
        yield* settle;
        writeFileSync(watched, "one");
        yield* atLeast(1);

        // The watch alone does not keep the connection past the idle time.
        yield* advance(31);
        yield* reach(closed, 1);

        const whileClosed = yield* SubscriptionRef.get(changes);

        writeFileSync(watched, "two (missed while closed)");
        yield* settle;

        const parked = (yield* SubscriptionRef.get(changes)).length;

        // The next call reconnects; the watch resubscribes and reports its paths as updated.
        yield* files.exists(directory);
        yield* atLeast(parked + 1);

        const resubscribed = (yield* SubscriptionRef.get(changes)).slice(parked);

        yield* settle;
        const counted = (yield* SubscriptionRef.get(changes)).length;

        writeFileSync(watched, "three");
        yield* atLeast(counted + 1);

        yield* Fiber.interrupt(fiber);

        return {
          firstChange: whileClosed[0]?.path,
          parked: parked === whileClosed.length,
          resubscribed,
          launched: yield* SubscriptionRef.get(launched),
          afterReconnect: (yield* SubscriptionRef.get(changes)).at(-1)?.path,
        };
      }),
    );

    expect(result).toEqual({
      firstChange: watched,
      parked: true,
      resubscribed: [{ path: watched, type: "update" }],
      launched: 2,
      afterReconnect: watched,
    });
  });

  test("resubscribed watches report each watched path", () => {
    expect(resubscribeChanges({ target: "/p", type: "entries", names: ["a", "b"] })).toEqual([
      { path: "/p/a", type: "update" },
      { path: "/p/b", type: "update" },
    ]);
    expect(resubscribeChanges({ target: "/p/HEAD", type: "file" })).toEqual([
      { path: "/p/HEAD", type: "update" },
    ]);
    expect(resubscribeChanges({ target: "/p", type: "directory", ignore: ["x"] })).toEqual([
      { path: "/p", type: "update" },
    ]);
  });
});
