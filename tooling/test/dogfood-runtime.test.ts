import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vite-plus/test";
import { runtimeImportCheck, stageRuntime } from "../dogfood/bootstrap.ts";

test("the staged Brain runtime imports its fs agent after a production-only install", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "dogfood-production-"));

  try {
    stageRuntime(path.resolve(import.meta.dirname, "../.."), directory);
    execFileSync(
      "pnpm",
      ["--filter", "@remote-opencode/brain...", "install", "--prod", "--frozen-lockfile"],
      { cwd: directory, timeout: 120_000, stdio: "pipe" },
    );

    const result = spawnSync(process.execPath, ["--input-type=module", "-e", runtimeImportCheck], {
      cwd: directory,
      encoding: "utf8",
      timeout: 10_000,
    });

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 150_000);
