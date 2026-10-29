import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { agentFileBackend } from "../src/files/agent.ts";
import { LocalFileBackend, LocalFiles } from "../src/files/local.ts";
import { rpcSandboxFiles, SandboxFilesHandlers, SandboxFilesRpcs } from "../src/files/rpc.ts";
import { SandboxFileBackend, type SandboxFiles } from "../src/files/sandbox-files.ts";
import { SandboxFsAgent, type FsAgentPackage } from "../src/files/sandbox-fs-agent.ts";
import { BrainSpawner } from "../src/routing/spawner.ts";
import { BrainProcess, SandboxTransports } from "../src/routing/transport.ts";
import { freshInstallRoot, packFsAgent } from "./fs-agent-package.ts";

/** The workspace fs agent as a tarball, installed into a root of its own. */
export const agentPackage: FsAgentPackage = { ...packFsAgent(), root: freshInstallRoot() };

export const nodeFileSystem = Effect.runSync(
  Effect.gen(function* () {
    return yield* FileSystem.FileSystem;
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

/** This machine's disk as `SandboxFiles`, for tests of adapters that take one directly. */
export const localFiles: SandboxFiles = Effect.runSync(
  Effect.gen(function* () {
    return yield* LocalFiles;
  }).pipe(Effect.provide(LocalFiles.layer), Effect.provide(NodeFileSystem.layer)),
);

/** A file backend whose every Sandbox is this machine's disk. */
export const LocalBackend: Layer.Layer<SandboxFileBackend> = LocalFileBackend.pipe(
  Layer.provide(NodeFileSystem.layer),
);

/** The RPC adapter against in-process handlers serving the local disk (no transport). */
export const InMemoryRpcBackend: Layer.Layer<SandboxFileBackend> = Layer.effect(
  SandboxFileBackend,
  Effect.gen(function* () {
    // Effect's in-process RPC client for the handlers below, built in this Layer's scope.
    const client = yield* RpcTest.makeClient(SandboxFilesRpcs);
    const files = rpcSandboxFiles(Effect.succeed(client));

    return () => files;
  }),
).pipe(
  Layer.provide(SandboxFilesHandlers),
  Layer.provide(LocalFiles.layer),
  Layer.provide(NodeFileSystem.layer),
);

/** The Brain's process facts, fixed; the environment is the test process's own. */
export const TestBrainProcess = BrainProcess.layerTest({ bootId: "test", env: process.env });

/** Transports whose every "Sandbox" is this machine, as `sh -c`. */
export const LocalTransports: Layer.Layer<SandboxTransports | BrainSpawner | BrainProcess> =
  SandboxTransports.layerLocal.pipe(
    Layer.provideMerge(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess)),
  );

/** `LocalTransports`, recording the Sandbox of every process started through them. */
export function recordingTransports(
  calls: string[],
): Layer.Layer<SandboxTransports | BrainSpawner | BrainProcess> {
  return Layer.effect(
    SandboxTransports,
    Effect.gen(function* () {
      const transports = yield* SandboxTransports;

      return SandboxTransports.of((sandbox) => {
        const transport = transports(sandbox);

        return {
          ...transport,
          run: (line, options) =>
            Effect.suspend(() => {
              calls.push(sandbox);

              return transport.run(line, options);
            }),
        };
      });
    }),
  ).pipe(
    Layer.provide(LocalTransports),
    Layer.merge(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess)),
  );
}

/** The production agent file backend, launched through `transports` (this machine by default). */
export function agentBackend(
  agent: FsAgentPackage = agentPackage,
  transports: Layer.Layer<SandboxTransports | BrainSpawner | BrainProcess> = LocalTransports,
): Layer.Layer<SandboxFileBackend | SandboxTransports | BrainSpawner | BrainProcess> {
  return agentFileBackend.pipe(
    Layer.provide(SandboxFsAgent.layer(agent)),
    Layer.provideMerge(transports),
  );
}
