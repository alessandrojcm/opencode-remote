import path from "node:path";
import {
  Cause,
  Duration,
  Effect,
  HashMap,
  Layer,
  Option,
  Queue,
  RcMap,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect";
import type * as PlatformError from "effect/PlatformError";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import { rpcSandboxFiles, SandboxFilesRpcs, type SandboxFilesClient } from "./rpc.ts";
import {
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

/** The agent connection currently open to a Sandbox; `generation` changes on every reconnect. */
interface LiveAgent {
  readonly client: SandboxFilesClient;
  readonly generation: number;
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
  yield* SubscriptionRef.update(live, HashMap.set(sandbox, { client, generation }));
  yield* Effect.logInfo(`fs agent connection to ${sandbox} opened`);

  // Added last, so it runs first: watches leave this client before it closes.
  yield* Effect.addFinalizer(() =>
    SubscriptionRef.update(live, (agents) =>
      Option.match(HashMap.get(agents, sandbox), {
        onNone: () => agents,
        onSome: (current) =>
          current.generation === generation ? HashMap.remove(agents, sandbox) : agents,
      }),
    ).pipe(Effect.andThen(Effect.logInfo(`fs agent connection to ${sandbox} closed`))),
  );

  return client;
});

/**
 * The changes a watch reports when it resubscribes on a new connection: the Sandbox may have
 * changed while no connection was open, so every watched path is reported as updated and its
 * consumer re-reads it.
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
 * The default file backend: per Sandbox, the pinned fs agent launched by `SandboxFsAgent` and
 * spoken to with `SandboxFilesRpcs` on its stdio. Each call holds the Sandbox's connection; it
 * closes `idleTimeToLive` after the last call ends and reopens on the next one.
 *
 * Watches do not hold the connection: a watch follows whichever connection is open, parks while
 * none is, and on resubscribing reports `resubscribeChanges`. Subscribing opens a connection once,
 * so a watch starts at once on an idle Sandbox.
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

      const watchTarget =
        (sandbox: string) =>
        (target: WatchTarget): Stream.Stream<WatchChange, PlatformError.PlatformError> =>
          Stream.unwrap(
            Effect.gen(function* () {
              // A failure here only parks the watch until another call connects.
              yield* Effect.scoped(RcMap.get(clients, sandbox)).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(`fs agent watch on ${sandbox} waits for a connection`, {
                    cause,
                  }),
                ),
              );

              const subscribed = yield* Ref.make(false);

              const onConnection = (agent: LiveAgent) =>
                Stream.unwrap(
                  Effect.map(Ref.getAndSet(subscribed, true), (again) => {
                    const changes = rpcSandboxFiles(Effect.succeed(agent.client)).watchTarget(
                      target,
                    );

                    return again
                      ? Stream.merge(changes, Stream.fromIterable(resubscribeChanges(target)))
                      : changes;
                  }),
                );

              return SubscriptionRef.changes(live).pipe(
                Stream.map((agents) => HashMap.get(agents, sandbox)),
                Stream.changesWith(
                  Option.makeEquivalence<LiveAgent>((a, b) => a.generation === b.generation),
                ),
                Stream.switchMap(
                  Option.match({ onNone: () => Stream.empty, onSome: onConnection }),
                ),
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
