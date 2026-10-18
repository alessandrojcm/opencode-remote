import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";

function withQualityFixture(run: (root: string) => void) {
  const root = mkdtempSync(resolve(tmpdir(), "remote-opencode-quality-"));

  try {
    symlinkSync(resolve("node_modules"), resolve(root, "node_modules"), "dir");
    run(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

function runTool(...args: string[]) {
  return spawnSync(resolve("node_modules/.bin/vp"), args, { encoding: "utf8", timeout: 15000 });
}

test("test layout rule rejects misplaced tests and runner imports but allows workspace test directories", () => {
  const root = mkdtempSync(resolve("test-layout-fixture-"));

  try {
    const cases = [
      { path: "root.test.ts", source: "export {};", rejected: true },
      { path: "src/probe.spec.ts", source: "export {};", rejected: true },
      { path: "src/test/probe.test.ts", source: "export {};", rejected: true },
      { path: "src/probe.ts", source: 'import "vite-plus/test";', rejected: true },
      { path: "src/node-probe.ts", source: 'import "node:test";', rejected: true },
      { path: "src/browser-probe.ts", source: 'import "vite-plus/test/browser";', rejected: true },
      { path: "test/probe.test.ts", source: 'import "vite-plus/test";', rejected: false },
      { path: "test/nested/probe.spec.ts", source: "export {};", rejected: false },
      { path: "test/setup.ts", source: 'import "vite-plus/test";', rejected: false },
      { path: "src/ordinary.ts", source: "export {};", rejected: false },
      {
        path: "vite.config.ts",
        source: 'import "vite-plus/test/browser-playwright";',
        rejected: false,
      },
    ];

    for (const fixture of cases) {
      const file = resolve(root, fixture.path);
      mkdirSync(resolve(file, ".."), { recursive: true });
      writeFileSync(file, `${fixture.source}\n`);
      const result = runTool("lint", file);
      const output = result.stdout + result.stderr;

      expect(result.status, `${fixture.path}: ${output}`).toBe(fixture.rejected ? 1 : 0);

      if (fixture.rejected) expect(output).toContain("repo(require-test-directory)");
    }
  } finally {
    rmSync(root, { recursive: true });
  }
}, 30000);

test("generic anti-slop rules run inside Svelte script blocks", () => {
  withQualityFixture((root) => {
    const file = resolve(root, "Probe.svelte");
    writeFileSync(
      file,
      '<script lang="ts">const label = Reflect.get({ name: "fixture" }, "name");</script>\n<p>{label}</p>\n',
    );

    const result = runTool("lint", file);

    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain("anti-slop(no-reflect-get)");
  });
}, 20000);

test("the Effect anti-slop plugin rejects manual catch-handler tag checks", () => {
  withQualityFixture((root) => {
    const file = resolve(root, "effect-probe.ts");
    writeFileSync(
      file,
      `import { Data, Effect } from "effect";

class Missing extends Data.TaggedError("Missing") {}

export const handled = Effect.catch(Effect.fail(new Missing()), (error) => {
  if (error._tag === "Missing") return Effect.succeed("fallback");

  return Effect.fail(error);
});
`,
    );

    const result = runTool("lint", file);

    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain("anti-slop-effect(no-manual-effect-error-tag)");
  });
}, 20000);

test("the vendored dictionary rule rejects unsafe intersection values", () => {
  withQualityFixture((root) => {
    const file = resolve(root, "dictionary-probe.ts");
    writeFileSync(
      file,
      `type Values = Record<string, unknown & object>;

export function read(values: Values) {
  return values;
}
`,
    );

    const result = runTool("lint", file);

    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain("anti-slop(no-unsafe-dictionary-type)");
  });
}, 20000);

test("Svelte formatting is enabled and reaches a stable result", () => {
  withQualityFixture((root) => {
    const file = resolve(root, "Probe.svelte");
    const source = '<script lang="ts">const label="fixture";</script><main><p>{label}</p></main>\n';
    writeFileSync(file, source);

    const first = runTool("fmt", file, "--write");
    const formatted = readFileSync(file, "utf8");

    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(formatted).not.toBe(source);

    const second = runTool("fmt", file, "--write");

    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(formatted);

    const lint = runTool("lint", file);

    expect(lint.status, lint.stdout + lint.stderr).toBe(0);
  });
}, 20000);
