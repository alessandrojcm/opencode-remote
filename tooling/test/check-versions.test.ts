import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parse, stringify } from "yaml";
import { expect, test } from "vite-plus/test";
import { checkVersions } from "../check-versions.ts";

test("accepts the installed dependency set", () => {
  expect(checkVersions(process.cwd())).toEqual([]);
});

test("rejects a Sprites SDK pin that drifts from its workerd metadata shim", () => {
  withVersionFixture((root) => {
    const path = resolve(root, "sprites/package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.dependencies["@fly/sprites"] = "0.2.4";
    writeFileSync(path, JSON.stringify(manifest));

    expect(checkVersions(root)).toContain(
      "Sprites metadata alias must match the pinned SDK version",
    );
  });
});

test("rejects an fs agent workspace version that differs from the Brain's exact pin", () => {
  withVersionFixture((root) => {
    const file = resolve(root, "brain/package.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.dependencies["@alessandrojcm/remote-opencode-fs-agent"] = "workspace:*";
    writeFileSync(file, JSON.stringify(manifest));

    expect(checkVersions(root)).toContain(
      "Brain fs agent pin must exactly match the workspace package version",
    );
  });
});

test("rejects runtime dependencies in the standalone fs agent package", () => {
  withVersionFixture((root) => {
    const file = resolve(root, "fs-agent/package.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.dependencies = { effect: "4.0.1" };
    writeFileSync(file, JSON.stringify(manifest));

    expect(checkVersions(root)).toContain(
      "The fs agent package must have zero runtime dependencies",
    );
  });
});

test("rejects an fs agent Effect package extension that drifts from pinned Effect", () => {
  withVersionFixture((root) => {
    const file = resolve(root, "pnpm-workspace.yaml");
    const workspace = parse(readFileSync(file, "utf8"));
    workspace.packageExtensions["@alessandrojcm/remote-opencode-fs-agent"].dependencies.effect =
      "4.0.0";
    writeFileSync(file, stringify(workspace));

    expect(checkVersions(root)).toContain(
      "The fs agent's Effect package extension must match pinned Effect",
    );
  });
});

test("rejects a missing fs agent Effect package extension", () => {
  withVersionFixture((root) => {
    const file = resolve(root, "pnpm-workspace.yaml");
    const workspace = parse(readFileSync(file, "utf8"));
    delete workspace.packageExtensions;
    writeFileSync(file, stringify(workspace));

    expect(checkVersions(root)).toContain(
      "The fs agent's Effect package extension must match pinned Effect",
    );
  });
});

function withVersionFixture(run: (root: string) => void) {
  const root = mkdtempSync(resolve(tmpdir(), "remote-opencode-versions-"));

  try {
    for (const path of [
      "package.json",
      "pnpm-workspace.yaml",
      "pwa/package.json",
      "worker/package.json",
      "brain/package.json",
      "contracts/package.json",
      "sprites/package.json",
      "sandbox/package.json",
      "fs-agent/package.json",
      "brain/node_modules/@opencode/server/package.json",
      "pwa/node_modules/@opencode/client/package.json",
      "node_modules/vite-plus/package.json",
    ]) {
      mkdirSync(resolve(root, path, ".."), { recursive: true });
      writeFileSync(resolve(root, path), readFileSync(path));
    }

    run(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

test("the CI command exits nonzero for a deliberate OpenCode/client mismatch", () => {
  withVersionFixture((root) => {
    const path = resolve(root, "pwa/package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.dependencies["@opencode/client"] = "2.0.0";
    writeFileSync(path, JSON.stringify(manifest));

    const result = spawnSync(process.execPath, ["tooling/check-versions.ts", root], {
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("OpenCode/client mismatch");
  });
});

test("rejects malformed workspace overrides at the file boundary", () => {
  withVersionFixture((root) => {
    writeFileSync(resolve(root, "pnpm-workspace.yaml"), "overrides: []\n");

    expect(() => checkVersions(root)).toThrow();
  });
});

test("rejects non-string dependency versions at the file boundary", () => {
  withVersionFixture((root) => {
    writeFileSync(
      resolve(root, "pwa/package.json"),
      JSON.stringify({ dependencies: { effect: 4 } }),
    );

    expect(() => checkVersions(root)).toThrow();
  });
});

test("rejects an Oxlint plugin version that differs from Vite+'s bundled linter", () => {
  withVersionFixture((root) => {
    const file = resolve(root, "package.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.devDependencies["@oxlint/plugins"] = "1.77.0";
    writeFileSync(file, JSON.stringify(manifest));

    expect(checkVersions(root)).toContain(
      "@oxlint/plugins must match Vite+'s bundled Oxlint version",
    );
  });
});

test("the emitted contracts resolve in a Node consumer", () => {
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      'import { Health } from "@remote-opencode/contracts"; import { Schema } from "effect"; console.log(JSON.stringify(Schema.decodeUnknownSync(Health)({service:"brain",status:"ok"})))',
    ],
    { cwd: resolve("brain"), encoding: "utf8" },
  );

  expect(JSON.parse(output)).toEqual({ service: "brain", status: "ok" });
});
