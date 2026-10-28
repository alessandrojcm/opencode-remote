import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Cause, Duration, Effect, FileSystem, Layer, Queue, RcMap, Schema, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import {
  SANDBOX_PATH,
  SandboxTransports,
  shq,
  type SandboxTransport,
} from "../routing/transport.ts";
import { rpcSandboxFiles, SandboxFilesRpcs, type SandboxFilesClient } from "./rpc.ts";
import { SandboxFileBackend } from "./sandbox-files.ts";

/** The bundled fs agent and the path it is uploaded to on each Sandbox. */
export interface AgentBundle {
  readonly source: Uint8Array;
  readonly path: string;
}

export function agentBundle(source: Uint8Array): AgentBundle {
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);

  return { source, path: `/tmp/oc-fs-agent-${hash}.mjs` };
}

export class AgentBundleMissing extends Schema.TaggedError<AgentBundleMissing>()(
  "AgentBundleMissing",
  { searched: Schema.Array(Schema.String) },
) {
  override get message() {
    return `fs agent bundle missing (looked in ${this.searched.join(", ")}); run pnpm run build first`;
  }
}

/**
 * Reads the fs agent bundle from the pinned package, in the Brain workspace or beside its
 * emitted server. The package version is the agent install identity.
 */
export const findAgentBundle = Effect.fn("AgentFileBackend.findAgentBundle")(function* () {
  const fs = yield* FileSystem.FileSystem;

  const searched = [
    new URL(
      "../../node_modules/@alessandrojcm/remote-opencode-fs-agent/dist/fs-agent.mjs",
      import.meta.url,
    ),
    new URL(
      "../node_modules/@alessandrojcm/remote-opencode-fs-agent/dist/fs-agent.mjs",
      import.meta.url,
    ),
  ].map((url) => fileURLToPath(url));

  for (const candidate of searched)
    if (yield* fs.exists(candidate)) return agentBundle(yield* fs.readFile(candidate));

  return yield* new AgentBundleMissing({ searched });
});

export class AgentUploadError extends Schema.TaggedError<AgentUploadError>()("AgentUploadError", {
  sandbox: Schema.String,
  exitCode: Schema.Number,
  stderr: Schema.String,
}) {}

/** Copies the bundle to the Sandbox unless it already has this exact bundle. */
const upload = Effect.fn("AgentFileBackend.upload")(function* (
  transport: SandboxTransport,
  bundle: AgentBundle,
) {
  const target = shq(bundle.path);

  const handle = yield* transport.run(
    `[ -f ${target} ] && exit 0; t=${target}.$$; cat > "$t" && mv -f "$t" ${target}`,
    { stdin: Stream.make(bundle.source), stdout: "ignore" },
  );

  const [stderr, exitCode] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
    { concurrency: 2 },
  );

  if (Number(exitCode) !== 0)
    return yield* new AgentUploadError({
      sandbox: transport.sandbox,
      exitCode: Number(exitCode),
      stderr: stderr.trim(),
    });
}, Effect.scoped);

/**
 * One agent process on the Sandbox, as the stream pair a Socket reads and writes. Scoped:
 * closing the scope ends the agent's stdin (it exits), then the transport reaps it.
 */
const agentProcess = Effect.fn("AgentFileBackend.agentProcess")(
  function* (sandbox: string, bundle: AgentBundle) {
    const transports = yield* SandboxTransports;
    const transport = transports(sandbox);

    yield* upload(transport, bundle);

    const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();

    const handle = yield* transport.run(`${SANDBOX_PATH}; exec node ${shq(bundle.path)}`, {
      stdin: Stream.fromQueue(input),
    });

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
  Effect.mapError(
    (cause) =>
      new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) }),
  ),
);

/**
 * An RPC client for one Sandbox's agent. The socket starts the agent on first use and again
 * (re-uploading if needed) whenever the agent or its transport goes away.
 */
const agentClient = Effect.fn("AgentFileBackend.agentClient")(function* (
  sandbox: string,
  bundle: AgentBundle,
) {
  const socket = yield* Socket.fromTransformStream(agentProcess(sandbox, bundle));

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
 * The default file backend: per Sandbox, a published bundled agent started
 * through the Sandbox's transport and spoken to with `SandboxFilesRpcs` on its stdio. One
 * connection per Sandbox, kept for the layer's lifetime.
 */
export function agentFileBackend(
  bundle: AgentBundle,
): Layer.Layer<SandboxFileBackend, never, SandboxTransports> {
  return Layer.effect(
    SandboxFileBackend,
    Effect.gen(function* () {
      const clients = yield* RcMap.make({
        lookup: (sandbox: string) => agentClient(sandbox, bundle),
        idleTimeToLive: Duration.infinity,
      });

      return (sandbox: string) => rpcSandboxFiles(RcMap.get(clients, sandbox));
    }),
  );
}
