import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { NodeFileSystem } from "@effect/platform-node";
import { Watcher } from "@opencode/core/filesystem/watcher";
import { Effect, Fiber, Layer, ManagedRuntime, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { routedWatcherLayer } from "../../src/routing/watcher.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { BrainSpawner } from "../../src/routing/spawner.ts";
import { SandboxTransports, shq } from "../../src/routing/transport.ts";
import { agentBackend, TestBrainProcess } from "../files.ts";
import { liveFsAgent } from "./fs-agent-package.ts";

/**
 * Opt-in acceptance for the routed OpenCode Watcher service replacement. It writes only to a
 * fresh temporary directory on a real Sandbox, receives that Sandbox's event through the routed
 * fs-agent backend, then interrupts the subscription before deleting the directory.
 */
const name = process.env.BRAIN_LIVE_SANDBOX;

if (!name) throw new Error("BRAIN_LIVE_SANDBOX (a Sandbox ssh host alias) is required");

const run = promisify(execFile);

const ssh = async (line: string) =>
  (await run("ssh", ["-T", "-o", "BatchMode=yes", name, line], { encoding: "utf8" })).stdout;

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const recordChange = (changes: Watcher.Update[]) => (change: Watcher.Update) =>
  Effect.sync(() => changes.push(change));

const collectChanges = (file: string, changes: Watcher.Update[]) =>
  Effect.gen(function* () {
    const watcher = yield* Watcher.Service;
    const updates = yield* watcher.subscribe({ path: file, type: "file" });

    yield* updates.pipe(Stream.runForEach(recordChange(changes)));
  });

describe(`routed watcher on live Sandbox ${name}`, () => {
  const token = randomUUID().slice(0, 8);
  const marker = "AGENTS.md";
  let directory = "";
  let file = "";

  const transports = SandboxTransports.layer().pipe(
    Layer.provideMerge(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess, NodeFileSystem.layer)),
  );

  const runtime = ManagedRuntime.make(
    routedWatcherLayer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(
            Watcher.Service,
            Watcher.Service.of({ subscribe: () => Effect.succeed(Stream.empty) }),
          ),
          SandboxRouter.layer({ routes: [], dataDirectory: "/brain-data" }).pipe(
            Layer.provide(ProjectRouteStore.layerMemory()),
          ),
          agentBackend(liveFsAgent, transports),
        ),
      ),
    ),
  );

  beforeAll(async () => {
    directory = (
      await ssh(`d=$(mktemp -d /tmp/watcher-live-${token}-XXXXXX) && realpath "$d"`)
    ).trim();
    file = `${directory}/${marker}`;
    await ssh(`printf %s initial > ${shq(file)}`);

    const router = await runtime.runPromise(SandboxRouter);

    await runtime.runPromise(router.add({ prefix: directory, sandbox: name }));
  });

  afterAll(async () => {
    await runtime.dispose();

    if (directory) {
      await ssh(`rm -rf ${shq(directory)}`);
    }
  });

  test("delivers a remote event and stops delivering after cancellation", async () => {
    const changes: Watcher.Update[] = [];
    const fiber = runtime.runFork(collectChanges(file, changes));

    try {
      // The file watcher is registered inside the remote fs-agent stream. Write repeatedly so a
      // slow first SSH/RPC connection cannot lose the only edge-triggered filesystem event.
      for (let attempt = 0; attempt < 20 && changes.length === 0; attempt++) {
        await pause(200);
        await ssh(`printf %s ${shq(`change-${attempt}`)} > ${shq(file)}`);
      }

      expect(changes).toContainEqual({ path: file, type: "update" });
    } finally {
      await runtime.runPromise(Fiber.interrupt(fiber));
    }

    const delivered = changes.length;

    await ssh(`printf %s cancelled > ${shq(file)}`);
    await pause(500);

    expect(changes).toHaveLength(delivered);
  }, 30000);
});
