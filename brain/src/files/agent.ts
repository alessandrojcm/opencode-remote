import path from "node:path";
import {
  Cause,
  Duration,
  Effect,
  Data,
  Exit,
  Fiber,
  HashMap,
  Layer,
  Option,
  Queue,
  RcMap,
  Ref,
  Schedule,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import type * as PlatformError from "effect/PlatformError";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import {
  fromWireError,
  rpcSandboxFiles,
  SandboxFileError,
  SandboxFilesRpcs,
  type SandboxFilesClient,
} from "./rpc.ts";
import {
  errnoOf,
  SandboxFileBackend,
  type SandboxFiles,
  type WatchChange,
  type WatchTarget,
} from "./sandbox-files.ts";
import { SandboxFsAgent } from "./sandbox-fs-agent.ts";

/**
 * How long a Sandbox's agent connection stays open after its last file call. Over the Sprites 2
 * internal network an open connection holds both the Sandbox and the Brain awake (ticket 69), so
 * this, plus the ControlMaster's `ControlPersist` and the platform's 30 s idle timeout, is how
 * long both stay up after the Brain last touched the Sandbox's files.
 */
export const AGENT_IDLE_TIME_TO_LIVE = Duration.seconds(30);

/**
 * The most entries a paused watch snapshots. OpenCode's routed watches are config directories
 * (`.opencode`, skills, local plugins) with `node_modules` and the like ignored, a few files, and
 * git `HEAD`: far below this. Past it the snapshot is `Overflow` and the watch falls back to
 * `resubscribeChanges` on its next connection.
 */
export const WATCH_SNAPSHOT_LIMIT = 2000;

/** How long closing a connection waits for one paused watch's snapshot before giving up on it. */
const WATCH_SNAPSHOT_TIMEOUT = Duration.seconds(10);

/** Concurrent `lstat`s while snapshotting a tree. */
const SNAPSHOT_CONCURRENCY = 16;

/**
 * A watched tree's state: each watched path that exists, mapped to its change signal (type, plus
 * mtime, size and inode for non-directories), or `Overflow` past `WATCH_SNAPSHOT_LIMIT`.
 */
export type WatchSnapshot = Data.TaggedEnum<{
  Entries: { readonly entries: ReadonlyMap<string, string> };
  Overflow: {};
}>;

export const WatchSnapshot = Data.taggedEnum<WatchSnapshot>();

/**
 * What a watch still has to report when it next subscribes: nothing (`CaughtUp`), the changes
 * since a snapshot taken while it was still subscribed, or unknown changes (no usable snapshot).
 */
type Pending = Data.TaggedEnum<{
  CaughtUp: {};
  Since: { readonly snapshot: WatchSnapshot };
  Unknown: {};
}>;

const Pending = Data.taggedEnum<Pending>();

/** A watch running on a connection; closing the connection runs `pause` and waits for it. */
interface AttachedWatch {
  readonly pause: Effect.Effect<void>;
}

/** The connection's attached watches; once `closing`, no more can attach. */
interface Attached {
  readonly closing: boolean;
  readonly watches: readonly AttachedWatch[];
}

/** The agent connection currently open to a Sandbox; `generation` changes on every reconnect. */
interface LiveAgent {
  readonly client: SandboxFilesClient;
  readonly generation: number;
  readonly attached: Ref.Ref<Attached>;
}

/**
 * One agent process on the Sandbox, as the stream pair a Socket reads and writes. Scoped:
 * closing the scope ends the agent's stdin (it exits), then the transport reaps it.
 */
const agentProcess = Effect.fn("AgentFileBackend.agentProcess")(
  function* (sandbox: string) {
    const agent = yield* SandboxFsAgent;
    const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const handle = yield* agent.launch(sandbox, { stdin: Stream.fromQueue(input) });

    // Added after the start, so it runs before the transport's own kill.
    yield* Effect.addFinalizer(() => Queue.end(input));

    yield* handle.stderr.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) => Effect.logWarning(`fs agent ${sandbox}: ${line}`)),
      Effect.ignore,
      Effect.forkScoped,
    );

    const connection: Socket.InputTransformStream = {
      readable: Stream.toReadableStream(handle.stdout),
      writable: new WritableStream<Uint8Array>({
        write: (chunk) => {
          Queue.offerUnsafe(input, chunk);
        },
        close: () => {
          Queue.endUnsafe(input);
        },
      }),
    };

    return connection;
  },
  // Not a SocketOpenError: the RPC client would retry that silently and leave calls waiting.
  // As a read error it fails the calls in flight with this cause, then reconnects on schedule.
  Effect.mapError(
    (cause) => new Socket.SocketError({ reason: new Socket.SocketReadError({ cause }) }),
  ),
);

/**
 * An RPC client for one Sandbox's agent, published in `live` while its scope is open. The
 * socket launches the agent on first use and again whenever the agent or its transport goes away.
 */
const agentClient = Effect.fn("AgentFileBackend.agentClient")(function* (
  sandbox: string,
  live: SubscriptionRef.SubscriptionRef<HashMap.HashMap<string, LiveAgent>>,
  generations: Ref.Ref<number>,
) {
  const socket = yield* Socket.fromTransformStream(agentProcess(sandbox));

  const protocol = yield* RpcClient.makeProtocolSocket({ retryTransientErrors: true }).pipe(
    Effect.provideService(Socket.Socket, socket),
    Effect.provide(RpcSerialization.layerNdjson),
  );

  const client: SandboxFilesClient = yield* RpcClient.make(SandboxFilesRpcs).pipe(
    Effect.provideService(RpcClient.Protocol, protocol),
  );

  const generation = yield* Ref.updateAndGet(generations, (n) => n + 1);
  const attached = yield* Ref.make<Attached>({ closing: false, watches: [] });

  yield* SubscriptionRef.update(live, HashMap.set(sandbox, { client, generation, attached }));
  yield* Effect.logInfo(`fs agent connection to ${sandbox} opened`);

  // Added last, so it runs first, while the client still works: new watches stop attaching, then
  // each attached watch snapshots its tree and detaches (its session fiber is interrupted and
  // awaited, which sends the agent its Interrupt), and only then does the client close.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* SubscriptionRef.update(live, (agents) =>
        Option.match(HashMap.get(agents, sandbox), {
          onNone: () => agents,
          onSome: (current) =>
            current.generation === generation ? HashMap.remove(agents, sandbox) : agents,
        }),
      );

      const watches = yield* Ref.modify(attached, (state): [readonly AttachedWatch[], Attached] => [
        state.watches,
        { closing: true, watches: [] },
      ]);

      yield* Effect.forEach(watches, (watch) => watch.pause, {
        concurrency: "unbounded",
        discard: true,
      });

      // A detached watch has only written its Interrupt; the agent stops reading stdin when the
      // connection closes, so one round trip behind those Interrupts makes it act on them first.
      if (watches.length > 0)
        yield* rpcSandboxFiles(Effect.succeed(client))
          .stat("/")
          .pipe(Effect.interruptible, Effect.timeout(WATCH_SNAPSHOT_TIMEOUT), Effect.ignore);

      yield* Effect.logInfo(`fs agent connection to ${sandbox} closed`);
    }),
  );

  return client;
});

/**
 * The changes a watch reports when it resubscribes without a usable snapshot (its tree was past
 * `WATCH_SNAPSHOT_LIMIT`, or snapshotting failed): every watched path, or a tree's root, as
 * updated, so its consumer re-reads it.
 */
export function resubscribeChanges(target: WatchTarget): readonly WatchChange[] {
  if (target.type === "entries")
    return (target.names ?? []).map((name) => ({
      path: path.join(target.target, name),
      type: "update" as const,
    }));

  return [{ path: target.target, type: "update" }];
}

/**
 * The changes between two snapshots of a watch's tree, in path order, shaped as the live watch
 * reports them. `before` undefined means "unknown": every path in `after` is reported as updated.
 */
export function snapshotChanges(
  before: ReadonlyMap<string, string> | undefined,
  after: ReadonlyMap<string, string>,
): readonly WatchChange[] {
  if (!before) return [...after.keys()].toSorted().map((file) => ({ path: file, type: "update" }));

  const paths = [...new Set([...before.keys(), ...after.keys()])].toSorted();

  return paths.flatMap((file): WatchChange[] => {
    const was = before.get(file);
    const now = after.get(file);

    if (was === undefined) return [{ path: file, type: "create" }];

    if (now === undefined) return [{ path: file, type: "delete" }];

    return was === now ? [] : [{ path: file, type: "update" }];
  });
}

/** The watch's `ignore` entries as the fs agent applies them: paths under the target, by prefix. */
function ignoredBy(target: WatchTarget) {
  const ignored = (target.ignore ?? []).map((entry) => path.resolve(target.target, entry));

  return (file: string) => ignored.some((entry) => file === entry || file.startsWith(`${entry}/`));
}

const notFound = (error: PlatformError.PlatformError) =>
  errnoOf(error).code === "ENOENT" || errnoOf(error).code === "ENOTDIR";

/** A path's change signal, or none when it does not exist. */
const signature = (files: SandboxFiles, file: string) =>
  files.lstat(file).pipe(
    Effect.map((info) =>
      Option.some(
        info.type === "Directory"
          ? info.type
          : [
              info.type,
              Option.getOrNull(Option.map(info.mtime, (d) => d.getTime())),
              info.size,
              Option.getOrNull(info.ino),
            ].join(":"),
      ),
    ),
    Effect.catchIf(notFound, () => Effect.succeed(Option.none<string>())),
  );

/** The entries under `directory`, or none when it is gone. */
const children = (files: SandboxFiles, directory: string) =>
  files.readDirectoryEntries(directory).pipe(
    Effect.map((entries) =>
      entries.map((entry) => ({ ...entry, path: path.join(directory, entry.name) })),
    ),
    Effect.catchIf(notFound, () => Effect.succeed([])),
  );

/** The paths a `directory` target watches, minus `ignore`, or none past `WATCH_SNAPSHOT_LIMIT`. */
const treePaths = Effect.fnUntraced(function* (files: SandboxFiles, target: WatchTarget) {
  const ignored = ignoredBy(target);
  const found: string[] = [];
  let directories = [target.target];

  while (directories.length > 0) {
    const listed = yield* Effect.forEach(directories, (dir) => children(files, dir), {
      concurrency: SNAPSHOT_CONCURRENCY,
    });

    const entries = listed.flat().filter((entry) => !ignored(entry.path));

    found.push(...entries.map((entry) => entry.path));

    if (found.length > WATCH_SNAPSHOT_LIMIT) return Option.none<readonly string[]>();

    directories = entries.filter((entry) => entry.type === "Directory").map((e) => e.path);
  }

  return Option.some<readonly string[]>(found);
});

/** The paths a target watches: a `file` or `entries` target's own, or a `directory`'s tree. */
const watchedPaths = (files: SandboxFiles, target: WatchTarget) => {
  if (target.type === "file") return Effect.succeed(Option.some([target.target]));

  if (target.type === "entries")
    return Effect.succeed(
      Option.some((target.names ?? []).map((name) => path.join(target.target, name))),
    );

  return treePaths(files, target);
};

/**
 * Snapshots what `target` watches through the agent's own `readDirectoryEntries` and `lstat`: a
 * `file` or `entries` target's paths, or a `directory` target's tree minus `ignore`, without
 * following symlinks. A tree past `WATCH_SNAPSHOT_LIMIT` entries is `Overflow`.
 */
export const snapshotWatch = Effect.fn("AgentFileBackend.snapshotWatch")(function* (
  files: SandboxFiles,
  target: WatchTarget,
) {
  const paths = yield* watchedPaths(files, target);

  if (Option.isNone(paths)) return WatchSnapshot.Overflow();

  const signatures = yield* Effect.forEach(
    paths.value,
    (file) =>
      Effect.map(
        signature(files, file),
        Option.map((value) => [file, value] as const),
      ),
    { concurrency: SNAPSHOT_CONCURRENCY },
  );

  return WatchSnapshot.Entries({ entries: new Map(signatures.flatMap(Option.toArray)) });
});

/**
 * The changes a watch reports on resubscribing, from what was pending and a fresh snapshot (none
 * if taking it failed).
 */
function reconnectChanges(
  target: WatchTarget,
  pending: Pending,
  now: Option.Option<WatchSnapshot>,
): readonly WatchChange[] {
  if (Pending.$is("CaughtUp")(pending)) return [];

  const fresh = Option.flatMap(now, (snapshot) =>
    WatchSnapshot.$match(snapshot, {
      Entries: ({ entries }) => Option.some(entries),
      Overflow: () => Option.none(),
    }),
  );

  const before = Pending.$match(pending, {
    CaughtUp: () => undefined,
    Unknown: () => undefined,
    Since: ({ snapshot }) =>
      WatchSnapshot.$match(snapshot, {
        Entries: ({ entries }) => entries,
        Overflow: () => undefined,
      }),
  });

  return Option.match(fresh, {
    onNone: () => resubscribeChanges(target),
    onSome: (entries) => snapshotChanges(before, entries),
  });
}

/** One watch's state across connections, shared by its sessions. */
interface Watch {
  readonly target: WatchTarget;
  readonly pending: Ref.Ref<Pending>;
  /**
   * Orders a session's catch-up report (offering the difference, then clearing `pending`) against
   * `pause` reading `pending` and interrupting it: `pause` sees either the state before the report
   * or after it, never between.
   */
  readonly catchUp: Semaphore.Semaphore;
  readonly out: Queue.Queue<WatchChange, PlatformError.PlatformError | Cause.Done>;
}

/** A Sandbox-side failure ends the watch; lost connections are retried, so they never get here. */
const watchFailure = (error: SandboxFileError | RpcClientError.RpcClientError) =>
  error instanceof SandboxFileError ? Effect.fail(fromWireError(error)) : Effect.die(error);

/**
 * The watch on one connection: subscribe, then (if changes were missed) one round trip so the
 * agent installs the watch before the rescan, report the difference, and forward live changes.
 * Lost connections resubscribe on the same client.
 */
const follow = (watch: Watch, agent: LiveAgent) => {
  const files = rpcSandboxFiles(Effect.succeed(agent.client));

  const session = Effect.gen(function* () {
    // The request is written before this returns, so it precedes the barrier's.
    const changes = yield* agent.client.watchTarget(watch.target, { asQueue: true });
    const missed = yield* Ref.get(watch.pending);

    if (!Pending.$is("CaughtUp")(missed)) {
      // The agent has no install acknowledgement; this round trip, queued behind the watch
      // request, is the barrier before the rescan.
      yield* files.stat(watch.target.target).pipe(Effect.ignore);

      const now = yield* Effect.option(snapshotWatch(files, watch.target));

      yield* watch.catchUp.withPermit(
        Effect.uninterruptible(
          Effect.andThen(
            Queue.offerAll(watch.out, reconnectChanges(watch.target, missed, now)),
            Ref.set(watch.pending, Pending.CaughtUp()),
          ),
        ),
      );
    }

    yield* Stream.fromQueue(changes).pipe(
      Stream.runForEach((change) => Queue.offer(watch.out, change)),
    );
  });

  return Effect.scoped(session).pipe(
    Effect.retry({
      schedule: Schedule.spaced("1 second"),
      while: (error) => error instanceof RpcClientError.RpcClientError,
    }),
    Effect.catch(watchFailure),
  );
};

/**
 * Snapshots the tree while the watch is still subscribed (so a change after the snapshot is
 * either reported live or found by the next diff), then detaches. A watch that has not yet
 * reported its last snapshot's changes keeps that one. Deciding and interrupting hold
 * `catchUp`, so a session cannot report (and clear) that snapshot in between.
 */
const pause = (watch: Watch, agent: LiveAgent, session: Fiber.Fiber<void, unknown>) =>
  watch.catchUp.withPermit(
    Effect.gen(function* () {
      if (Pending.$is("CaughtUp")(yield* Ref.get(watch.pending))) {
        const snapshot = yield* snapshotWatch(
          rpcSandboxFiles(Effect.succeed(agent.client)),
          watch.target,
        ).pipe(Effect.interruptible, Effect.timeout(WATCH_SNAPSHOT_TIMEOUT), Effect.option);

        yield* Ref.set(
          watch.pending,
          Option.match(snapshot, {
            onNone: () => Pending.Unknown(),
            onSome: (value) => Pending.Since({ snapshot: value }),
          }),
        );
      }

      yield* Fiber.interrupt(session);
    }),
  );

/** Joins `agent`'s attached watches, unless it is closing; leaves them with the scope. */
const join = (agent: LiveAgent, attached: AttachedWatch) =>
  Effect.acquireRelease(
    Ref.modify(agent.attached, (state): [boolean, Attached] =>
      state.closing ? [false, state] : [true, { ...state, watches: [...state.watches, attached] }],
    ),
    () =>
      Ref.update(agent.attached, (state) => ({
        ...state,
        watches: state.watches.filter((other) => other !== attached),
      })),
  );

/** Runs the watch on `agent` until that connection pauses it or the watch fails. */
const attach = (watch: Watch, agent: LiveAgent) =>
  Effect.scoped(
    Effect.gen(function* () {
      const session = yield* Effect.forkScoped(follow(watch, agent));
      const joined = yield* join(agent, { pause: pause(watch, agent, session) });

      // The connection is already closing: wait for the next one.
      if (!joined) yield* Fiber.interrupt(session);

      const exit = yield* Fiber.await(session);

      if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
    }),
  );

/** The next connection to `sandbox` other than generation `last`. */
const nextAgent = (
  live: SubscriptionRef.SubscriptionRef<HashMap.HashMap<string, LiveAgent>>,
  sandbox: string,
  last: number | undefined,
) =>
  SubscriptionRef.changes(live).pipe(
    Stream.map((agents) => HashMap.get(agents, sandbox)),
    Stream.filter(Option.isSome),
    Stream.map((agent) => agent.value),
    Stream.filter((agent) => agent.generation !== last),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  );

/** Attaches the watch to each new connection in turn, forever. */
const followConnections = (
  watch: Watch,
  live: SubscriptionRef.SubscriptionRef<HashMap.HashMap<string, LiveAgent>>,
  sandbox: string,
  last: number | undefined,
): Effect.Effect<never, PlatformError.PlatformError> =>
  Effect.flatMap(nextAgent(live, sandbox, last), (agent) =>
    Effect.andThen(
      attach(watch, agent),
      Effect.suspend(() => followConnections(watch, live, sandbox, agent.generation)),
    ),
  );

/**
 * The default file backend: per Sandbox, the pinned fs agent launched by `SandboxFsAgent` and
 * spoken to with `SandboxFilesRpcs` on its stdio. Each call holds the Sandbox's connection; it
 * closes `idleTimeToLive` after the last call ends and reopens on the next one.
 *
 * Watches do not hold the connection: a watch attaches to whichever connection is open and parks
 * while none is. When a connection closes, each attached watch snapshots its tree and detaches
 * before the client goes. On the next connection it subscribes again, waits one round trip, takes
 * a new snapshot and reports the difference as concrete create, update and delete changes.
 * Subscribing opens a connection once, so a watch starts at once on an idle Sandbox.
 */
export const agentFileBackendWith = (options: {
  readonly idleTimeToLive: Duration.Input;
}): Layer.Layer<SandboxFileBackend, never, SandboxFsAgent> =>
  Layer.effect(
    SandboxFileBackend,
    Effect.gen(function* () {
      const live = yield* SubscriptionRef.make(HashMap.empty<string, LiveAgent>());
      const generations = yield* Ref.make(0);

      const clients = yield* RcMap.make({
        lookup: (sandbox: string) => agentClient(sandbox, live, generations),
        idleTimeToLive: options.idleTimeToLive,
      });

      // A failure here only parks the watch until another call connects.
      const connect = (sandbox: string) =>
        Effect.scoped(RcMap.get(clients, sandbox)).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`fs agent watch on ${sandbox} waits for a connection`, { cause }),
          ),
        );

      const watchTarget =
        (sandbox: string) =>
        (target: WatchTarget): Stream.Stream<WatchChange, PlatformError.PlatformError> =>
          Stream.callback<WatchChange, PlatformError.PlatformError>((out) =>
            Effect.gen(function* () {
              yield* connect(sandbox);

              const pending = yield* Ref.make<Pending>(Pending.CaughtUp());
              const catchUp = yield* Semaphore.make(1);

              return yield* followConnections(
                { target, pending, catchUp, out },
                live,
                sandbox,
                undefined,
              );
            }),
          );

      return (sandbox: string): SandboxFiles => ({
        ...rpcSandboxFiles(RcMap.get(clients, sandbox)),
        watchTarget: watchTarget(sandbox),
      });
    }),
  );

/** `agentFileBackendWith` at the production idle time (`AGENT_IDLE_TIME_TO_LIVE`). */
export const agentFileBackend: Layer.Layer<SandboxFileBackend, never, SandboxFsAgent> =
  agentFileBackendWith({ idleTimeToLive: AGENT_IDLE_TIME_TO_LIVE });
