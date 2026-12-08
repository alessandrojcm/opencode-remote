import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { NodeFileSystem } from "@effect/platform-node";
import { Cause, Effect, Exit, Layer, ManagedRuntime, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as Spawner from "effect/process/ChildProcessSpawner";
import { afterAll, describe, expect, test } from "vite-plus/test";
import {
  BrainSpawner,
  KILL_NOT_RUNNING,
  killLine,
  SandboxSpawners,
} from "../../src/routing/spawner.ts";
import { pinnedFsAgent } from "../../src/files/sandbox-fs-agent.ts";
import { BrainProcess, SandboxTransports } from "../../src/routing/transport.ts";
import { agentBackend } from "../files.ts";

/**
 * Opt-in live run of Sandbox process cleanup over the production ssh transport and agent file
 * backend, against a real Sandbox: closing a process's scope or killing it must stop the remote
 * process session (children included), not just the local ssh client, and must remove its pid
 * file. It uses its own boot ID and pid directory, so a Brain on the same Sandbox is untouched.
 * Run it on a machine whose ssh config reaches the Sandbox by name (the Brain); see
 * brain/README.md.
 */
const name = process.env.BRAIN_LIVE_SANDBOX;

if (!name) throw new Error("BRAIN_LIVE_SANDBOX (a Sandbox ssh host alias) is required");

const run = promisify(execFile);
const owner = `live-spawner-${randomUUID()}`;
const pidDirectory = `/tmp/${owner}`;

/** The Sandbox, read over plain ssh rather than through the code under test. */
const ssh = async (line: string) =>
  (await run("ssh", ["-T", "-o", "BatchMode=yes", name, line], { encoding: "utf8" })).stdout
    .trim()
    .split("\n")
    .at(-1) ?? "";

/** Live processes in the remote session `sid`, as `pid:comm` (empty when none). */
const session = (sid: number) =>
  ssh(
    `ps -e -o sid=,pid=,stat=,comm= | awk '$1 == ${sid} && $3 !~ /^Z/ { printf "%s:%s ", $2, $4 }'; echo`,
  );

const pidFiles = () => ssh(`ls ${pidDirectory} 2>/dev/null | wc -l`);

/** Waits on the Sandbox, as an Effect, until `read` gives `expected`. */
const settled = (read: () => Promise<string>, expected: string) =>
  Effect.promise(() => eventually(read, expected));

const eventually = async (read: () => Promise<string>, expected: string) => {
  let last = await read();

  for (let attempt = 0; attempt < 100 && last !== expected; attempt++) last = await read();

  return last;
};

describe(`live Sandbox processes on ${name}`, () => {
  const runtime = ManagedRuntime.make(
    SandboxSpawners.layer.pipe(
      Layer.provideMerge(
        // The registry package, as production installs it: the default (a local `npm pack`
        // tarball) does not exist on a remote Sandbox, so pid-file removal would silently fail.
        agentBackend(
          pinnedFsAgent,
          SandboxTransports.layer().pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                BrainSpawner.layer,
                BrainProcess.layerTest({ bootId: owner, env: process.env, pidDirectory }),
                NodeFileSystem.layer,
              ),
            ),
          ),
        ),
      ),
    ),
  );

  const spawner = () => runtime.runSync(SandboxSpawners)(name);

  afterAll(async () => {
    await runtime.dispose();
    await ssh(`rm -rf ${pidDirectory}; echo`);
  });

  /** Starts `sleep 120` with a child `sleep 120`, returning the session ID (the shell's pid). */
  const started = (handle: Spawner.ChildProcessHandle) =>
    handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runHead,
      Effect.map((line) => Number(Option.getOrElse(line, () => "").trim())),
    );

  const tree = ChildProcess.make("sh", ["-c", "sleep 120 & echo $$; wait"], { cwd: "/tmp" });

  test("closing the scope without a kill stops the remote session and removes its pid file", async () => {
    const sid = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* spawner().spawn(tree);
        const sid = yield* started(handle);

        // Running, children included, before release.
        const running = yield* Effect.promise(() => session(sid));

        expect(running).toContain(`${sid}:sh`);
        expect(running).toContain(":sleep");
        expect(yield* Effect.promise(pidFiles)).toBe("1");

        return sid;
      }).pipe(Effect.scoped),
    );

    expect(await eventually(() => session(sid), "")).toBe("");
    expect(await eventually(pidFiles, "0")).toBe("0");
  });

  test("a kill stops the remote session and reads as killed by its signal", async () => {
    const result = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* spawner().spawn(tree);
        const sid = yield* started(handle);

        yield* handle.kill();

        return { sid, exit: yield* Effect.exit(handle.exitCode) };
      }).pipe(Effect.scoped),
    );

    expect(Exit.isFailure(result.exit) ? Cause.squash(result.exit.cause) : undefined).toMatchObject(
      { cause: { signal: "SIGTERM" } },
    );
    expect(await eventually(() => session(result.sid), "")).toBe("");
    expect(await eventually(pidFiles, "0")).toBe("0");
  });

  test("releasing one process leaves another running beside it", async () => {
    const sids = await runtime.runPromise(
      Effect.gen(function* () {
        const kept = yield* spawner().spawn(tree);
        const keptSid = yield* started(kept);

        const releasedSid = yield* Effect.gen(function* () {
          return yield* started(yield* spawner().spawn(tree));
        }).pipe(Effect.scoped);

        const releasedSession = () => session(releasedSid);

        expect(yield* settled(releasedSession, "")).toBe("");
        expect(yield* Effect.promise(() => session(keptSid))).toContain(":sleep");
        expect(yield* settled(pidFiles, "1")).toBe("1");

        return [keptSid, releasedSid];
      }).pipe(Effect.scoped),
    );

    for (const sid of sids) expect(await eventually(() => session(sid), "")).toBe("");
    expect(await eventually(pidFiles, "0")).toBe("0");
  });

  test("closing the scope stops children that outlive the session's leader", async () => {
    let sid = 0;

    try {
      await runtime.runPromise(
        Effect.gen(function* () {
          const handle = yield* spawner().spawn(
            ChildProcess.make("sh", ["-c", "sleep 120 & echo $$; exit 0"], { cwd: "/tmp" }),
          );

          sid = yield* started(handle);

          const leaderGone = () => ssh(`kill -0 ${sid} 2>/dev/null && echo alive || echo gone`);

          expect(yield* settled(leaderGone, "gone")).toBe("gone");
          expect(yield* Effect.promise(() => session(sid))).toContain(":sleep");
        }).pipe(Effect.scoped),
      );

      expect(await eventually(() => session(sid), "")).toBe("");
      expect(await eventually(pidFiles, "0")).toBe("0");
    } finally {
      if (sid) await ssh(`pkill -KILL -s ${sid}; echo`);
    }
  });

  test("passes a 255 the process chose through", async () => {
    const code = await runtime.runPromise(
      Effect.gen(function* () {
        const handle = yield* spawner().spawn(ChildProcess.make("sh", ["-c", "exit 255"]));

        return Number(yield* handle.exitCode);
      }).pipe(Effect.scoped),
    );

    expect(code).toBe(255);
  });

  test("a kill line leaves a process that reused a recorded pid alone", async () => {
    const pid = await ssh(
      `mkdir -p ${pidDirectory}; nohup sleep 120 >/dev/null 2>&1 & echo "$! 1" > ${pidDirectory}/reused; echo $!`,
    );

    const status = await ssh(`(${killLine("reused", "SIGKILL", pidDirectory)}); echo $?`);

    expect(status).toBe(String(KILL_NOT_RUNNING));
    expect(await ssh(`kill -0 ${pid} && echo alive`)).toBe("alive");

    await ssh(`kill -KILL ${pid}; rm -f ${pidDirectory}/reused; echo`);
  });
});
