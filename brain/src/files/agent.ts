import { Cause, Duration, Effect, Layer, Queue, RcMap, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import { rpcSandboxFiles, SandboxFilesRpcs, type SandboxFilesClient } from "./rpc.ts";
import { SandboxFileBackend } from "./sandbox-files.ts";
import { SandboxFsAgent } from "./sandbox-fs-agent.ts";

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
 * An RPC client for one Sandbox's agent. The socket launches the agent on first use and again
 * whenever the agent or its transport goes away.
 */
const agentClient = Effect.fn("AgentFileBackend.agentClient")(function* (sandbox: string) {
  const socket = yield* Socket.fromTransformStream(agentProcess(sandbox));

  const protocol = yield* RpcClient.makeProtocolSocket({ retryTransientErrors: true }).pipe(
    Effect.provideService(Socket.Socket, socket),
    Effect.provide(RpcSerialization.layerNdjson),
  );

  const client: SandboxFilesClient = yield* RpcClient.make(SandboxFilesRpcs).pipe(
    Effect.provideService(RpcClient.Protocol, protocol),
  );

  return client;
});

/**
 * The default file backend: per Sandbox, the pinned fs agent launched by `SandboxFsAgent` and
 * spoken to with `SandboxFilesRpcs` on its stdio. One connection per Sandbox, kept for the
 * layer's lifetime.
 */
export const agentFileBackend: Layer.Layer<SandboxFileBackend, never, SandboxFsAgent> =
  Layer.effect(
    SandboxFileBackend,
    Effect.gen(function* () {
      const clients = yield* RcMap.make({
        lookup: (sandbox: string) => agentClient(sandbox),
        idleTimeToLive: Duration.infinity,
      });

      return (sandbox: string) => rpcSandboxFiles(RcMap.get(clients, sandbox));
    }),
  );
