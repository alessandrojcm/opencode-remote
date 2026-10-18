import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";

test("the built Brain starts and serves requests on Node", async () => {
  const child = spawn(process.execPath, ["brain/dist/index.mjs"], {
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });

  try {
    const [data] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
    const url = String(data).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    expect(url).toBeDefined();
    const response = await fetch(new URL("healthz", url), { signal: AbortSignal.timeout(5000) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ service: "brain", status: "ok" });
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
});

test("embedded OpenCode boots on Node with an isolated database and enforced auth", () => {
  const root = mkdtempSync(resolve(tmpdir(), "remote-opencode-node-"));

  try {
    const output = execFileSync(process.execPath, ["test/embedded-smoke.ts"], {
      cwd: resolve("brain"),
      encoding: "utf8",
      timeout: 30000,
      env: {
        ...process.env,
        NODE_EMBEDDED_SMOKE_ROOT: root,
        HOME: root,
        XDG_CONFIG_HOME: resolve(root, "config"),
        XDG_DATA_HOME: resolve(root, "data"),
        XDG_CACHE_HOME: resolve(root, "cache"),
      },
    });

    const line = output.split("\n").find((line) => line.startsWith("NODE_EMBEDDED_SMOKE="));
    expect(line).toBeDefined();
    const result = JSON.parse(line!.slice("NODE_EMBEDDED_SMOKE=".length));
    expect(result.unauthorized).toBe(401);
    expect(result.status).toBe(200);
    expect(existsSync(resolve(root, "opencode.db"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true });
  }
}, 35000);
