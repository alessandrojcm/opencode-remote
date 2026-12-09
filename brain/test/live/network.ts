import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { BrainSpawner, processLine, sweepEarlierBoots } from "../../src/routing/spawner.ts";
import { BrainProcess, SandboxTransports } from "../../src/routing/transport.ts";
import { liveSandbox, liveSsh, liveTarget, liveTransports } from "./transport.ts";

/**
 * Opt-in live checks of the transport itself against a real Sandbox (ticket 63): a burst of
 * concurrent sessions with and without a ControlMaster, a remote kill, and the crash-cleanup
 * sweep of a command whose Brain-side client died. `sprites-internal.ts` checks
 * sleep and wake through the Sprites API.
 * Run it on the Brain; see brain/README.md.
 */
const name = liveSandbox;
const id = randomUUID().slice(0, 8);
const pidDirectory = `/tmp/live-network-${id}`;

const exec = promisify(execFile);

/** Ends the Brain's ControlMaster to the Sandbox, if one runs. */
const closeMaster = () =>
  exec(liveTarget.command, ["-O", "exit", ...liveTarget.options, liveTarget.host]).catch(
    () => undefined,
  );

const brain = (bootId: string) =>
  liveTransports.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        BrainSpawner.layer,
        BrainProcess.layerTest({ bootId, env: process.env, pidDirectory }),
        NodeFileSystem.layer,
      ),
    ),
  );

/** Runs `line` through the transport to completion: its exit code and stdout. */
const complete = (line: string) =>
  Effect.gen(function* () {
    const transports = yield* SandboxTransports;
    const handle = yield* transports(name).run(line, { stdin: "ignore", stderr: "ignore" });

    const [stdout, code] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
      { concurrency: 2 },
    );

    return { code: Number(code), stdout: stdout.trim() };
  }).pipe(Effect.scoped);

const eventually = async (read: () => Promise<string>, done: (value: string) => boolean) => {
  let last = await read();

  for (let attempt = 0; attempt < 100 && !done(last); attempt++) last = await read();

  return last;
};

/** Waits until the Sandbox has `file`'s pid record. */
const recorded = (file: string) =>
  eventually(
    () => liveSsh(`cat ${pidDirectory}/${file} 2>/dev/null; echo`),
    (text) => text.trim() !== "",
  );

describe(`live transport on ${name}`, () => {
  const runtime = ManagedRuntime.make(brain(`earlier-${id}`));

  afterAll(async () => {
    await runtime.dispose();
    // Separate lines: `pkill -f` would match a shell whose command line names the directory.
    await liveSsh(`pkill -f '[l]ive-network-${id}'; echo`);
    await liveSsh(`rm -rf ${pidDirectory}`);
  });

  const burst = (size: number) =>
    runtime.runPromise(
      Effect.forEach(
        Array.from({ length: size }, (_, index) => index),
        (index) => complete(`sleep 1; echo ${index}`),
        { concurrency: "unbounded" },
      ),
    );

  test("a burst of 24 concurrent sessions completes, from no connection and over a master", async () => {
    await closeMaster();

    const cold = await burst(24);

    expect(cold.map((result) => result.code)).toEqual(Array(24).fill(0));
    expect(cold.map((result) => Number(result.stdout))).toEqual([...Array(24).keys()]);

    // The burst left a ControlMaster; these all multiplex over it.
    const warm = await burst(24);

    expect(warm.map((result) => result.code)).toEqual(Array(24).fill(0));
  }, 120000);

  test("a command killed on the Sandbox reads as ssh's 255, as with plain OpenSSH", async () => {
    const killed = await runtime.runPromise(complete("kill -TERM $$; sleep 5"));

    expect(killed.code).toBe(255);
  });

  test("the sweep stops what a crashed boot's dead client left running", async () => {
    const file = `earlier-${id}-crash`;
    const command = ChildProcess.make("sh", ["-c", `exec sleep 300 # live-network-${id}`]);

    // A crash: the local ssh client dies by SIGKILL and no remote stop runs.
    await runtime.runPromise(
      Effect.gen(function* () {
        const transports = yield* SandboxTransports;

        const handle = yield* transports(name).run(processLine(command, file, {}, pidDirectory), {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        });

        yield* Effect.promise(() => recorded(file));

        process.kill(Number(handle.pid), "SIGKILL");
        yield* handle.exitCode.pipe(Effect.ignore);
      }).pipe(Effect.scoped),
    );

    const pid = (await liveSsh(`cut -d' ' -f1 ${pidDirectory}/${file}`)).trim();

    // Plain OpenSSH: the remote command outlives its killed client.
    expect((await liveSsh(`kill -0 ${pid} 2>/dev/null && echo alive || echo gone`)).trim()).toBe(
      "alive",
    );

    const later = ManagedRuntime.make(brain(`later-${id}`));

    try {
      const killed = await later.runPromise(sweepEarlierBoots(name));

      expect(killed).toBeGreaterThanOrEqual(1);
    } finally {
      await later.dispose();
    }

    expect(
      (
        await eventually(
          () => liveSsh(`kill -0 ${pid} 2>/dev/null && echo alive || echo gone`),
          (text) => text.trim() === "gone",
        )
      ).trim(),
    ).toBe("gone");
    expect((await liveSsh(`ls ${pidDirectory} | wc -l`)).trim()).toBe("0");
  }, 120000);
});
