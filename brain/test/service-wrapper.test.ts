import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "vite-plus/test";

const wrapper = path.resolve(import.meta.dirname, "../bin/brain-service");
const root = mkdtempSync(path.join(tmpdir(), "brain-service-"));
const procfs = existsSync("/proc/self/environ");

chmodSync(wrapper, 0o755);

afterAll(() => rmSync(root, { recursive: true, force: true }));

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

  const child = spawn(wrapper, [], {
    env: { ...process.env, BRAIN_ENTRY: entry, MODE: mode, LEFTOVER_FILE: leftoverFile },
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
