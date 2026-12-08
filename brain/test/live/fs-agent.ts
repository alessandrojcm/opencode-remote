import { randomUUID } from "node:crypto";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { SandboxFsAgent } from "../../src/files/sandbox-fs-agent.ts";
import { BrainSpawner } from "../../src/routing/spawner.ts";
import { shq } from "../../src/routing/transport.ts";
import { TestBrainProcess } from "../files.ts";
import { isAccessSuccess, launchAndCall } from "../fs-agent-package.ts";
import { liveFsAgent } from "./fs-agent-package.ts";
import { liveSandbox, liveSsh, liveToolPath, liveTransports } from "./transport.ts";

/**
 * Opt-in: a real Sandbox installs the exact fs-agent pin through the ssh transport, into a fresh
 * root, then serves RPC. `BRAIN_LIVE_FS_AGENT_PACKAGE` selects a pre-uploaded tarball for an
 * unpublished candidate. See brain/README.md.
 */
const name = liveSandbox;

const ssh = liveSsh;

const root = `/tmp/fs-agent-live-${randomUUID().slice(0, 8)}`;
const pkg = { ...liveFsAgent, root };

const transports = liveTransports.pipe(
  Layer.provide(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess, NodeFileSystem.layer)),
);

const using = <A, E>(body: (agent: SandboxFsAgent["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* SandboxFsAgent);
    }).pipe(Effect.provide(SandboxFsAgent.layer(pkg).pipe(Layer.provide(transports)))),
  );

describe(`fs agent on live Sandbox ${name}`, () => {
  afterAll(() => ssh(`rm -rf ${shq(root)}`));

  test("npm is on the transport's PATH", async () => {
    const version = await ssh(`${liveToolPath}; npm --version`);

    expect(version.trim()).not.toBe("");
  });

  test("installs the exact pinned version, then launches it", async () => {
    await using((agent) => agent.install(name));

    expect((await ssh(`ls ${shq(root)}`)).trim()).toBe(liveFsAgent.version);

    const reply = await using((agent) => launchAndCall(agent, name));

    expect(isAccessSuccess(reply)).toBe(true);
  }, 180000);
});
