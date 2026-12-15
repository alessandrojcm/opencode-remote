import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vite-plus/test";
import { runtimeInstallArgs, stageRuntime } from "../deploy/bootstrap.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(() => {
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Waits for the emitted Brain's ready line, or for it to exit first. */
function boot(runtime: string, home: string) {
  return new Promise<{ readonly ready: boolean; readonly output: string }>((resolve) => {
    const child = spawn(process.execPath, [path.join(runtime, "brain", "dist", "index.mjs")], {
      cwd: runtime,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, "config"),
        XDG_DATA_HOME: path.join(home, "data"),
        XDG_STATE_HOME: path.join(home, "state"),
        XDG_CACHE_HOME: path.join(home, "cache"),
        BRAIN_PASSWORD: "runtime-install-test",
        BRAIN_HOSTNAME: "127.0.0.1",
        PORT: "0",
        BRAIN_DIRECTORY: path.join(home, "srv", "brain"),
        BRAIN_SPRITE_API: "none",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let settled = false;

    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve({ ready, output });
    };

    const timer = setTimeout(() => finish(false), 90_000);

    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => {
        output += chunk.toString();

        if (output.includes("Brain listening at")) finish(true);
      });
    child.on("exit", () => finish(false));
  });
}

test("a fresh production-only install of the staged runtime boots the emitted Brain", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "runtime-install-"));
  roots.push(temp);
  const runtime = path.join(temp, "runtime");
  stageRuntime(root, runtime);

  // The bootstrap's own install arguments, offline from this workspace's store. pnpm otherwise
  // picks a per-filesystem store, which is empty when the temporary directory is on another mount.
  const store = spawnSync("pnpm", ["store", "path"], { cwd: root, encoding: "utf8" });

  expect(store.status, store.stderr).toBe(0);

  const install = spawnSync(
    "pnpm",
    [...runtimeInstallArgs, "--offline", "--store-dir", store.stdout.trim()],
    {
      cwd: runtime,
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
    },
  );

  expect(install.status, install.stderr).toBe(0);

  // The claude-agent provider dynamically imports @opencode/core's optional
  // @anthropic-ai/claude-agent-sdk peer; the production install must resolve it from the Brain.
  const sdk = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "console.log(typeof (await import('@anthropic-ai/claude-agent-sdk')).query)",
    ],
    { cwd: path.join(runtime, "brain"), encoding: "utf8" },
  );

  expect(sdk.status, sdk.stderr).toBe(0);
  expect(sdk.stdout.trim()).toBe("function");

  const home = path.join(temp, "home");
  mkdirSync(home);

  const result = await boot(runtime, home);

  expect(result.output).not.toContain("ERR_MODULE_NOT_FOUND");
  expect(result.ready).toBe(true);
}, 180_000);
