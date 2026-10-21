import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";

test("the built Brain starts and serves requests on Node", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "remote-opencode-brain-"));

  const child = spawn(process.execPath, ["brain/dist/index.mjs"], {
    env: {
      ...process.env,
      PORT: "0",
      BRAIN_PASSWORD: "tooling-smoke",
      // The default, /srv/brain, needs base setup; off a Brain it is an isolated directory.
      BRAIN_DIRECTORY: resolve(root, "srv", "brain"),
      HOME: root,
      XDG_CONFIG_HOME: resolve(root, "config"),
      XDG_DATA_HOME: resolve(root, "data"),
      XDG_STATE_HOME: resolve(root, "state"),
      XDG_CACHE_HOME: resolve(root, "cache"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });

  try {
    let output = "";

    const url = await new Promise<string>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`Brain did not start: ${output}`)), 30000);

      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();

        const found = /Brain listening at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];

        if (found) {
          clearTimeout(timer);
          done(found);
        }
      });
    });

    const response = await fetch(new URL("healthz", url), { signal: AbortSignal.timeout(5000) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ service: "brain", status: "ok" });
    expect((await fetch(new URL("api/info", url))).status).toBe(401);
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }

    rmSync(root, { recursive: true, force: true });
  }
}, 35000);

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
