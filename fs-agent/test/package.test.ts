import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import { Schema } from "effect";
import { expect, test } from "vite-plus/test";
import { SANDBOX_FILES_PROTOCOL_VERSION } from "../src/rpc.ts";

const packageDirectory = resolve(import.meta.dirname, "..");

test("npm pack installs a dependency-free bundled CLI that reports startup, serves RPC, and exits at EOF", async () => {
  const directory = mkdtempSync(resolve(tmpdir(), "fs-agent-pack-"));

  try {
    const packed = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ filename: Schema.String })),
    )(
      JSON.parse(
        execFileSync(
          "npm",
          ["pack", "--json", "--ignore-scripts", "--pack-destination", directory],
          {
            cwd: packageDirectory,
            encoding: "utf8",
          },
        ),
      ),
    );

    const tarball = resolve(directory, packed[0]!.filename);

    execFileSync("npm", ["init", "--yes"], { cwd: directory, stdio: "ignore" });
    execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
      cwd: directory,
      stdio: "ignore",
    });

    const packageRoot = resolve(directory, "node_modules/@alessandrojcm/remote-opencode-fs-agent");

    const run = spawnSync(resolve(directory, "node_modules/.bin/remote-opencode-fs-agent"), [], {
      encoding: "utf8",
      input: "",
      timeout: 5000,
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      `${JSON.stringify({ protocolVersion: SANDBOX_FILES_PROTOCOL_VERSION })}\n`,
    );

    const child = spawn(process.execPath, [resolve(packageRoot, "dist/fs-agent.mjs")], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdin.write(
      '{"_tag":"Request","id":1,"tag":"access","payload":{"path":"/"},"headers":{}}\n',
    );
    const [response] = await once(child.stdout, "data");
    child.stdin.end();
    const [exitCode] = await once(child, "close");

    expect(exitCode).toBe(0);

    const exit = Schema.decodeUnknownSync(
      Schema.Struct({
        _tag: Schema.Literal("Exit"),
        requestId: Schema.Number,
        exit: Schema.Struct({ _tag: Schema.Literal("Success") }),
      }),
    )(JSON.parse(String(response)));

    expect(exit.requestId).toBe(1);
    expect(readdirSync(resolve(directory, "node_modules"))).not.toContain("effect");

    const manifest = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }))(
      JSON.parse(readFileSync(resolve(packageDirectory, "package.json"), "utf8")),
    );

    expect(basename(tarball)).toContain(`remote-opencode-fs-agent-${manifest.version}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);
