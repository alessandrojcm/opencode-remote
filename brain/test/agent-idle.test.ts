import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Schema,
  Stream,
  SubscriptionRef,
  type Scope,
} from "effect";
import { makeHandle } from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";
import { afterAll, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  agentFileBackendWith,
  resubscribeChanges,
  snapshotChanges,
  snapshotWatch,
  WATCH_SNAPSHOT_LIMIT,
  WatchSnapshot,
} from "../src/files/agent.ts";
import { SandboxFileBackend, type WatchChange } from "../src/files/sandbox-files.ts";
import { SandboxFsAgent } from "../src/files/sandbox-fs-agent.ts";
import { agentPackage, localFiles, LocalTransports } from "./files.ts";

/** Agent launches and closed agent connections, counted by `countingAgent`. */
class AgentCounts extends Context.Service<
  AgentCounts,
  {
    readonly launched: SubscriptionRef.SubscriptionRef<number>;
    readonly closed: SubscriptionRef.SubscriptionRef<number>;
  }
>()("test/AgentCounts") {}

const Id = Schema.optional(Schema.Union([Schema.String, Schema.Number]));

/** The fields the tests read from one ndjson RPC message. */
const RawMessage = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.String,
    id: Id,
    requestId: Id,
    tag: Schema.optional(Schema.String),
    payload: Schema.optional(Schema.Struct({ path: Schema.optional(Schema.String) })),
  }),
);

/**
 * One RPC message between the Brain and the agent: its kind (`Request`, `Interrupt`, `Exit`, …),
 * the request it is or answers, and for a request its RPC and path.
 */
interface WireMessage {
  readonly kind: string;
  readonly id: string;
  readonly tag?: string | undefined;
  readonly path?: string | undefined;
}

/**
 * What crossed the agents' stdin since the last `wire.reset()` (plus `"end"` when one closed),
 * and an optional hook run, before the Brain sees it, on each response to a request.
 */
interface Wire {
  sent: (WireMessage | "end")[];
  readonly requests: Map<string, WireMessage>;
  onExit: ((request: WireMessage) => void) | undefined;
  reset(): void;
}

const wire: Wire = {
  sent: [],
  requests: new Map(),
  onExit: undefined,
  reset() {
    this.sent = [];
    this.requests.clear();
    this.onExit = undefined;
  },
};

/** Splits a byte stream into ndjson messages, calling `each` on every complete line. */
function ndjson(each: (message: WireMessage) => void) {
  const decoder = new TextDecoder();
  let buffered = "";

  return (chunk: Uint8Array) =>
    Effect.sync(() => {
      buffered += decoder.decode(chunk, { stream: true });

      const lines = buffered.split("\n");

      buffered = lines.pop() ?? "";

      for (const line of lines)
        for (const raw of Option.toArray(Schema.decodeUnknownOption(RawMessage)(line)))
          each({
            kind: raw._tag,
            id: String(raw.id ?? raw.requestId),
            tag: raw.tag,
            path: raw.payload?.path,
          });
    });
}

/** The real agent over the local transport, counting launches and closes and logging the wire. */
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

          const stdin = options.stdin.pipe(
            Stream.tap(
              ndjson((message) => {
                wire.sent.push(message);

                if (message.kind === "Request") wire.requests.set(message.id, message);
              }),
            ),
            Stream.ensuring(Effect.sync(() => wire.sent.push("end"))),
          );

          const handle = yield* agent.launch(sandbox, { stdin });

          const stdout = handle.stdout.pipe(
            Stream.tap(
              ndjson((message) => {
                const request = wire.requests.get(message.id);

                if (message.kind === "Exit" && request) wire.onExit?.(request);
              }),
            ),
          );

          yield* SubscriptionRef.update(counts.launched, (n) => n + 1);

          return makeHandle({ ...handle, stdout });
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

beforeEach(() => wire.reset());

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

  test("a tree changed while idle-closed reports each changed descendant after reconnecting", async () => {
    const directory = path.join(root(), ".opencode");
    const commands = path.join(directory, "commands");
    const file = (name: string) => path.join(commands, name);

    mkdirSync(commands, { recursive: true });
    mkdirSync(path.join(directory, "node_modules", "pkg"), { recursive: true });
    writeFileSync(file("foo.md"), "foo");
    writeFileSync(file("old.md"), "old");
    writeFileSync(path.join(directory, "node_modules", "pkg", "index.js"), "1");

    const result = await run(
      Effect.gen(function* () {
        const files = (yield* SandboxFileBackend)("sbx");
        const { launched, closed } = yield* AgentCounts;
        const changes = yield* SubscriptionRef.make<readonly WatchChange[]>([]);

        // OpenCode's config watch on `.opencode`, as `ConfigWatch.plan` builds it.
        yield* files
          .watchTarget({
            target: directory,
            type: "directory",
            ignore: ["node_modules", "**/{node_modules}/**"],
          })
          .pipe(
            Stream.runForEach((change) => record(changes, change)),
            Effect.forkScoped,
          );

        yield* reach(launched, 1);
        yield* settle;
        yield* advance(31);
        yield* reach(closed, 1);

        writeFileSync(file("foo.md"), "foo, edited while closed");
        writeFileSync(file("new.md"), "new");
        rmSync(file("old.md"));
        writeFileSync(path.join(directory, "node_modules", "pkg", "index.js"), "2 (ignored)");
        yield* settle;

        const parked = (yield* SubscriptionRef.get(changes)).length;

        yield* files.exists(directory);
        yield* seenAtLeast(changes, parked + 3);
        yield* settle;

        const reported = (yield* SubscriptionRef.get(changes)).slice(parked);

        return {
          parked,
          reported,
          // The command observer's filter (`isDirectorySource` on `commands`).
          commands: reported.filter((change) => change.path.startsWith(`${commands}/`)).length,
        };
      }),
    );

    expect(result).toEqual({
      parked: 0,
      reported: [
        { path: file("foo.md"), type: "update" },
        { path: file("new.md"), type: "create" },
        { path: file("old.md"), type: "delete" },
      ],
      commands: 3,
    });
  });

  test("on reconnecting, the watch is subscribed before the rescan reads the tree", async () => {
    const directory = path.join(root(), ".opencode");
    const foo = path.join(directory, "commands", "foo.md");

    mkdirSync(path.dirname(foo), { recursive: true });
    writeFileSync(foo, "foo");

    const result = await run(
      Effect.gen(function* () {
        const files = (yield* SandboxFileBackend)("sbx");
        const { launched, closed } = yield* AgentCounts;
        const changes = yield* SubscriptionRef.make<readonly WatchChange[]>([]);

        yield* files.watchTarget({ target: directory, type: "directory" }).pipe(
          Stream.runForEach((change) => record(changes, change)),
          Effect.forkScoped,
        );

        yield* reach(launched, 1);
        yield* settle;
        yield* advance(31);
        yield* reach(closed, 1);
        writeFileSync(path.join(directory, "while-closed.md"), "x");

        // Edit foo.md just after the rescan has read it: only the live watch can report that.
        wire.reset();
        wire.onExit = (request) => {
          if (request.tag === "lstat" && request.path === foo) {
            wire.onExit = undefined;
            writeFileSync(foo, "edited after the rescan read it");
          }
        };

        yield* files.exists(directory);
        yield* seenAtLeast(changes, 2);
        yield* settle;

        const order = wire.sent.flatMap((message) =>
          message === "end" || message.kind !== "Request" || !message.tag ? [] : [message.tag],
        );

        return {
          watchFirst: order.indexOf("watchTarget") < order.indexOf("readDirectoryEntries"),
          changes: (yield* SubscriptionRef.get(changes)).map((change) => change.path),
        };
      }),
    );

    expect(result.watchFirst).toBe(true);
    expect(result.changes).toContain(path.join(directory, "while-closed.md"));
    expect(result.changes).toContain(foo);
  });

  test("closing the connection snapshots each watch, then detaches it, then closes the agent", async () => {
    const directory = root();

    writeFileSync(path.join(directory, "HEAD"), "ref: refs/heads/main");

    const result = await run(
      Effect.gen(function* () {
        const files = (yield* SandboxFileBackend)("sbx");
        const { launched, closed } = yield* AgentCounts;

        yield* files
          .watchTarget({ target: path.join(directory, "HEAD"), type: "file" })
          .pipe(Stream.runDrain, Effect.forkScoped);

        yield* reach(launched, 1);
        yield* settle;

        const watch = [...wire.requests.entries()].find(([, m]) => m.tag === "watchTarget")?.[0];

        wire.sent = [];
        yield* advance(31);
        yield* reach(closed, 1);

        return wire.sent.map((message) => {
          if (message === "end") return "end";

          if (message.kind === "Interrupt" && message.id === watch) return "detach";

          return message.kind === "Request" ? (message.tag ?? message.kind) : message.kind;
        });
      }),
    );

    const ack = (tags: readonly string[]) => tags.filter((tag) => tag !== "Ack" && tag !== "Ping");

    expect(ack(result)).toEqual(["lstat", "detach", "stat", "end"]);
  });

  test("snapshots report concrete changes, bounded by the snapshot limit", async () => {
    expect(
      snapshotChanges(
        new Map([
          ["/p/a", "File:1:1:1"],
          ["/p/b", "File:1:1:2"],
        ]),
        new Map([
          ["/p/a", "File:2:1:1"],
          ["/p/c", "File:1:1:3"],
        ]),
      ),
    ).toEqual([
      { path: "/p/a", type: "update" },
      { path: "/p/b", type: "delete" },
      { path: "/p/c", type: "create" },
    ]);
    expect(snapshotChanges(undefined, new Map([["/p/a", "File:1:1:1"]]))).toEqual([
      { path: "/p/a", type: "update" },
    ]);

    const big = root();

    for (let i = 0; i <= WATCH_SNAPSHOT_LIMIT; i++) writeFileSync(path.join(big, `f${i}`), "");

    const ignoredOnly = root();

    mkdirSync(path.join(ignoredOnly, "node_modules"));

    for (let i = 0; i <= WATCH_SNAPSHOT_LIMIT; i++)
      writeFileSync(path.join(ignoredOnly, "node_modules", `f${i}`), "");

    const [overflow, ignored] = await Effect.runPromise(
      Effect.all([
        snapshotWatch(localFiles, { target: big, type: "directory" }),
        snapshotWatch(localFiles, {
          target: ignoredOnly,
          type: "directory",
          ignore: ["node_modules"],
        }),
      ]),
    );

    expect(overflow).toEqual(WatchSnapshot.Overflow());
    expect(ignored).toEqual(WatchSnapshot.Entries({ entries: new Map() }));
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
