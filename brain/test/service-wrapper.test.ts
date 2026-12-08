import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "vite-plus/test";

const wrapper = path.resolve(import.meta.dirname, "../bin/brain-service");
const root = mkdtempSync(path.join(tmpdir(), "brain-service-"));
const procfs = existsSync("/proc/self/environ");

chmodSync(wrapper, 0o755);

afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * The real wrapper kills every process it can read that carries any BRAIN_SERVICE_RUN (one Brain
 * Service per Sprite). On a host with an active Brain Service, such as a Brain Sprite, these
 * tests would kill its ssh clients and `sprite proxy`. Every process this file starts carries
 * OWNER; before each wrapper launch, `refuseForeignRuns` fails (it does not skip) when any other
 * readable process carries a BRAIN_SERVICE_RUN. Run them on a disposable host or a Sandbox,
 * never beside a live Brain.
 */
const ownerEnv = { BRAIN_SERVICE_TEST_OWNER: randomUUID() };
const OWNER = `BRAIN_SERVICE_TEST_OWNER=${ownerEnv.BRAIN_SERVICE_TEST_OWNER}`;

/** Readable processes carrying a BRAIN_SERVICE_RUN that this file did not start. */
const foreignRuns = () =>
  readdirSync("/proc").flatMap((entry) => {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) return [];

    try {
      const environ = readFileSync(`/proc/${entry}/environ`, "utf8").split("\0");

      return environ.some((line) => line.startsWith("BRAIN_SERVICE_RUN=")) &&
        !environ.includes(OWNER)
        ? [Number(entry)]
        : [];
    } catch {
      // The wrapper cannot read (so cannot match) this process either.
      return [];
    }
  });

const refuseForeignRuns = () => {
  if (!procfs) return;

  const foreign = foreignRuns();

  if (foreign.length > 0)
    throw new Error(
      `Refusing to run bin/brain-service here: processes ${foreign.join(", ")} carry a ` +
        "BRAIN_SERVICE_RUN that these tests did not start (an active Brain Service?). The " +
        "wrapper would kill them. Run the wrapper tests on a disposable host.",
    );
};

/**
 * A stand-in server: starts a long `sleep` in its own session (as the ssh clients and the
 * daemonised ControlMaster are), records its pid, then does what `mode` says.
 */
const entry = path.join(root, "server.mjs");

writeFileSync(
  entry,
  `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const leftover = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
leftover.unref();
writeFileSync(process.env.LEFTOVER_FILE, String(leftover.pid));
process.on("SIGTERM", () => { writeFileSync(process.env.LEFTOVER_FILE + ".term", "1"); process.exit(0); });
if (process.env.MODE === "exit") process.exit(3);
setInterval(() => {}, 1000);
`,
);

/** Running, not merely an unreaped zombie (procfs state `Z`). */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return procfs ? !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")) : true;
  } catch {
    return false;
  }
};

async function runWrapper(mode: "exit" | "wait", name: string, act?: (pid: number) => void) {
  const leftoverFile = path.join(root, `${name}.pid`);

  refuseForeignRuns();

  const child = spawn(wrapper, [], {
    env: {
      ...process.env,
      ...ownerEnv,
      BRAIN_ENTRY: entry,
      MODE: mode,
      LEFTOVER_FILE: leftoverFile,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });

  let stderr = "";

  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));

  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve)).then(
    (code) => [code] as const,
  );

  for (let attempt = 0; attempt < 100 && !existsSync(leftoverFile); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 20));

  const leftover = Number(readFileSync(leftoverFile, "utf8"));

  act?.(child.pid ?? 0);

  const [code] = await exited;

  return { code, leftover, stderr, terminated: existsSync(`${leftoverFile}.term`) };
}

const serverPid = (wrapperPid: number) =>
  Number(execFileSync("pgrep", ["-P", String(wrapperPid), "node"], { encoding: "utf8" }).trim());

describe("brain-service", () => {
  test("exits with the server's status", async () => {
    const result = await runWrapper("exit", "status");

    expect(result.code).toBe(3);

    if (!procfs) process.kill(result.leftover, "SIGKILL");
  });

  test("forwards SIGTERM to the server and waits for it", async () => {
    const result = await runWrapper("wait", "term", (pid) => {
      setTimeout(() => process.kill(pid, "SIGTERM"), 300);
    });

    expect(result.terminated).toBe(true);
    expect(result.code).toBe(0);

    if (!procfs) process.kill(result.leftover, "SIGKILL");
  });

  test.runIf(procfs)("kills what an exited server left running, and nothing else", async () => {
    const unrelated = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });

    unrelated.unref();

    const result = await runWrapper("exit", "leftover");

    expect(alive(result.leftover)).toBe(false);
    expect(alive(unrelated.pid ?? 0)).toBe(true);
    expect(result.stderr).toMatch(/killed 1 leftover/);
    process.kill(unrelated.pid ?? 0, "SIGKILL");
  });

  /**
   * A detached process that looks like an earlier run's ssh client or `sprite proxy`; `owned`
   * false makes it look like another Brain's.
   */
  const earlierRun = (owned = true) => {
    const env: NodeJS.ProcessEnv = { ...process.env, BRAIN_SERVICE_RUN: "1-1-earlier" };

    if (owned) env.BRAIN_SERVICE_TEST_OWNER = ownerEnv.BRAIN_SERVICE_TEST_OWNER;

    const earlier = spawn("sleep", ["300"], { detached: true, stdio: "ignore", env });

    earlier.unref();

    return earlier.pid ?? 0;
  };

  /**
   * Cleanup for a stand-in that the wrapper should already have killed: kills it if it still
   * exists, so a failed assertion cannot leak a detached `sleep 300`. Only "no such process"
   * (ESRCH) is ignored; any other kill error fails the test.
   */
  const killIfAlive = (pid: number) => {
    if (pid <= 0) return;

    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  };

  test.runIf(procfs)("refuses to run beside a BRAIN_SERVICE_RUN it did not start", async () => {
    const foreign = earlierRun(false);

    try {
      await expect(runWrapper("exit", "foreign")).rejects.toThrow(
        new RegExp(`Refusing to run bin/brain-service here: processes .*\\b${foreign}\\b`),
      );
      expect(alive(foreign)).toBe(true);
    } finally {
      killIfAlive(foreign);
    }
  });

  test.runIf(procfs)("on start, kills what an earlier run left behind", async () => {
    const earlier = earlierRun();
    let killedByStart = false;

    try {
      const result = await runWrapper("wait", "start", (pid) => {
        killedByStart = !alive(earlier);
        process.kill(pid, "SIGTERM");
      });

      expect(killedByStart).toBe(true);
      expect(result.stderr).toMatch(/killed 1 process\(es\) left by an earlier run/);
    } finally {
      killIfAlive(earlier);
    }
  });

  test.runIf(procfs)(
    "after a crash, also kills an earlier run's leftovers that appeared during this run",
    async () => {
      let earlier = 0;

      try {
        const result = await runWrapper("wait", "earlier", (pid) => {
          // As a `services restart` can leave: the old teardown's ControlMaster and proxy.
          earlier = earlierRun();
          setTimeout(() => process.kill(serverPid(pid), "SIGKILL"), 300);
        });

        expect(result.code).toBe(137);
        expect(alive(result.leftover)).toBe(false);
        expect(alive(earlier)).toBe(false);
        expect(result.stderr).toMatch(/killed 2 leftover/);
      } finally {
        killIfAlive(earlier);
      }
    },
  );

  test.runIf(procfs)(
    "after a crash (SIGKILL) the Service can restart: nothing is left",
    async () => {
      const result = await runWrapper("wait", "crash", (pid) => {
        setTimeout(() => process.kill(serverPid(pid), "SIGKILL"), 300);
      });

      expect(result.code).toBe(137);
      expect(alive(result.leftover)).toBe(false);
    },
  );
});
