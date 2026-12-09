import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import { Credential } from "@opencode/core/credential";
import { Integration } from "@opencode/schema/integration";
import { EffectFlock } from "@opencode/util/effect-flock";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { FSUtil } from "@opencode/util/fs-util";
import { Global } from "@opencode/util/global";
import { Hash } from "@opencode/util/hash";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { realtimeFlockReplacement } from "../src/flock.ts";
import { routedFSUtilLayer } from "../src/routing/routed-fs.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import { LocalBackend } from "./files.ts";

const DAY = 86_400_000;

let root = "";

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "flock-")));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const state = () => path.join(root, "state");

/** OpenCode's global directories under `root`, so locks and data stay in the test. */
const globalDirectories = () =>
  Global.node.replace(
    Global.layerWith({
      home: root,
      data: path.join(root, "data"),
      config: path.join(root, "config"),
      cache: path.join(root, "cache"),
      state: state(),
      tmp: path.join(root, "tmp"),
    }),
  );

/**
 * What a Brain that died between `EffectFlock`'s two lock writes leaves behind (ticket 60): a lock
 * directory holding only a `heartbeat`, last touched four days ago.
 */
function plantAbandonedLock(key: string) {
  const directory = path.join(state(), "locks", `${Hash.fast(key)}.lock`);
  const heartbeat = path.join(directory, "heartbeat");
  const touched = new Date(Date.now() - 4 * DAY);

  mkdirSync(directory, { recursive: true });
  writeFileSync(heartbeat, "");
  utimesSync(heartbeat, touched, touched);
  utimesSync(directory, touched, touched);
}

/**
 * A Brain that has spent five days in Sprite warm pauses since it booted: the monotonic clock
 * `EffectFlock` measures staleness with stood still while real time moved on.
 */
function warmPausedFor(lag: number) {
  const now = performance.now.bind(performance);

  vi.spyOn(performance, "now").mockImplementation(() => now() - lag);
}

/** The Brain's own FSUtil (routed, with no routes here), as the emitted Brain builds it. */
const brainFSUtil = routedFSUtilLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      SandboxRouter.layer({ routes: [], dataDirectory: "/brain-data" }).pipe(
        Layer.provide(ProjectRouteStore.layerMemory()),
      ),
      LocalBackend,
      NodeFileSystem.layer,
    ),
  ),
  // An empty route table cannot be refused.
  Layer.orDie,
);

/** Takes an abandoned `credential-refresh` lock through OpenCode's `EffectFlock`, with its own 2 s timeout. */
function acquireAbandoned(replacements: LayerNode.Replacements) {
  const key = "credential-refresh:cred_abandoned";

  plantAbandonedLock(key);

  return Effect.gen(function* () {
    const flock = yield* EffectFlock.Service;

    yield* Effect.scoped(flock.acquire(key, undefined, { timeoutMs: 2000 }));

    return "acquired";
  }).pipe(
    Effect.catchTag("LockTimeoutError", () => Effect.succeed("timed out")),
    Effect.provide(
      LayerNode.compile(EffectFlock.node, {
        replacements: [globalDirectories(), FSUtil.node.replace(brainFSUtil), ...replacements],
      }),
    ),
    Effect.runPromise,
  );
}

const refreshed = Schema.Struct({ access: Schema.String });

/**
 * OpenCode's own `Credential.refresh` (in-memory database) on a credential whose refresh lock was
 * abandoned: the call provider loading, and so prompt admission, waits on.
 */
function refreshAbandoned() {
  return Effect.gen(function* () {
    const credential = yield* Credential.Service;

    const stored = yield* credential.create({
      integrationID: Schema.decodeUnknownSync(Integration.ID)("opencode"),
      value: {
        type: "oauth",
        methodID: Schema.decodeUnknownSync(Integration.MethodID)("login"),
        refresh: "refresh-token",
        access: "expired",
        expires: Date.now() - 1,
      },
    });

    plantAbandonedLock(`credential-refresh:${stored.id}`);

    return yield* credential.refresh(stored.id, {
      stale: () => true,
      refresh: (current) =>
        Effect.succeed({
          type: "oauth" as const,
          methodID: current.methodID,
          refresh: current.refresh,
          access: "fresh",
          expires: Date.now() + DAY,
        }),
    });
  }).pipe(
    Effect.map((value) => Schema.decodeUnknownSync(refreshed)(value).access),
    Effect.provide(
      LayerNode.compile(Credential.node, {
        replacements: [
          globalDirectories(),
          FSUtil.node.replace(brainFSUtil),
          realtimeFlockReplacement,
        ],
      }),
    ),
    Effect.runPromise,
  );
}

test("the Brain's FSUtil lets EffectFlock break an abandoned lock while the clocks agree", async () => {
  expect(await acquireAbandoned([])).toBe("acquired");
});

test("after warm pauses, stock EffectFlock takes an abandoned lock for a live one", async () => {
  warmPausedFor(5 * DAY);

  expect(await acquireAbandoned([])).toBe("timed out");
});

test("after warm pauses, the Brain's EffectFlock breaks an abandoned lock", async () => {
  warmPausedFor(5 * DAY);

  expect(await acquireAbandoned([realtimeFlockReplacement])).toBe("acquired");
});

test("after warm pauses, a credential refresh completes despite an abandoned lock", async () => {
  warmPausedFor(5 * DAY);

  const started = Date.now();

  expect(await refreshAbandoned()).toBe("fresh");
  expect(Date.now() - started).toBeLessThan(5000);
}, 15000);

test("a live lock is still respected after warm pauses", async () => {
  warmPausedFor(5 * DAY);

  const key = "credential-refresh:cred_live";

  const result = await Effect.gen(function* () {
    const flock = yield* EffectFlock.Service;

    yield* flock.acquire(key);

    return yield* Effect.scoped(flock.acquire(key, undefined, { timeoutMs: 1000 })).pipe(
      Effect.as("acquired twice"),
      Effect.catchTag("LockTimeoutError", () => Effect.succeed("held")),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      LayerNode.compile(EffectFlock.node, {
        replacements: [
          globalDirectories(),
          FSUtil.node.replace(brainFSUtil),
          realtimeFlockReplacement,
        ],
      }),
    ),
    Effect.runPromise,
  );

  expect(result).toBe("held");
});
