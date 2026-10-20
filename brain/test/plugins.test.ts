import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Directory, Document } from "@opencode/schema/config";
import { AbsolutePath } from "@opencode/schema/schema";
import { Effect, Layer, Logger } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { PluginGuard, scanPlugin } from "../src/plugins/guard.ts";
import { pluginRoots } from "../src/plugins/source.ts";

let root = "";

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "plugins-")));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A plugin that uses direct file and process APIs across its local module graph. */
function writeDirectPlugin(directory: string) {
  const entry = path.join(directory, "index.ts");

  write(
    entry,
    [
      'import { tool } from "./lib/tool.ts";',
      'import { $ } from "bun";',
      "// import fs from 'node:fs' in a comment is not code",
      "export default { id: 'x', setup: async () => { await Bun.spawn(['ls']); return tool; } };",
    ].join("\n"),
  );

  write(
    path.join(directory, "lib", "tool.ts"),
    'import { readFile } from "node:fs/promises";\nexport const tool = await import("child_process");\n',
  );

  write(path.join(directory, "node_modules", "dep", "index.js"), 'require("fs");\n');

  return entry;
}

/** Runs against a guard Layer, collecting the warnings it logs. */
function withGuard<A>(layer: Layer.Layer<PluginGuard>, body: Effect.Effect<A, never, PluginGuard>) {
  const logged: string[] = [];

  const collector = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") logged.push(String([message].flat()[0]));
  });

  return Effect.runPromise(
    body.pipe(Effect.provide(Layer.merge(layer, Logger.layer([collector])))),
  ).then((value) => ({ value, logged }));
}

interface GuardFixture {
  readonly layer: Layer.Layer<PluginGuard>;
  /** A plugin target the guard flags. */
  readonly flagged: string;
  /** A plugin target that only uses the Sandbox module. */
  readonly clean: string;
}

/** The `PluginGuard` contract, the same for every guard Layer. */
function pluginGuardContract(name: string, fixture: () => GuardFixture) {
  describe(`PluginGuard: ${name}`, () => {
    test("reports nothing before a check", async () => {
      const { value } = await withGuard(
        fixture().layer,
        Effect.flatMap(PluginGuard, (g) => g.warnings),
      );

      expect(value.size).toBe(0);
    });

    test("passes a clean plugin, and warns once per change for a flagged one", async () => {
      const { layer, flagged, clean } = fixture();

      const { value, logged } = await withGuard(
        layer,
        Effect.gen(function* () {
          const guard = yield* PluginGuard;

          yield* guard.check(clean);
          yield* guard.check(flagged);
          yield* guard.check(flagged);

          return yield* guard.warnings;
        }),
      );

      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain(flagged);
      expect(logged[0]).toMatch(/@remote-opencode\/sandbox/);
      expect([...value.keys()]).toEqual([flagged]);
      expect(value.get(flagged)?.length).toBeGreaterThan(0);
    });
  });
}

pluginGuardContract("scanning the Brain's disk", () => {
  const clean = path.join(root, "clean.ts");

  write(clean, 'import { sandbox } from "@remote-opencode/sandbox";\nexport default sandbox;\n');

  return {
    layer: PluginGuard.layer.pipe(Layer.provide(NodeFileSystem.layer)),
    flagged: writeDirectPlugin(path.join(root, "contract")),
    clean,
  };
});

pluginGuardContract("recorded findings", () => ({
  layer: PluginGuard.layerTest({
    "/plugins/flagged.ts": [{ file: "/plugins/flagged.ts", what: 'import "node:fs"' }],
  }),
  flagged: "/plugins/flagged.ts",
  clean: "/plugins/clean.ts",
}));

describe("plugin guard scan", () => {
  test("flags direct file and process APIs across the local module graph", async () => {
    const entry = writeDirectPlugin(path.join(root, "direct"));

    const findings = await Effect.runPromise(
      scanPlugin(entry).pipe(Effect.provide(NodeFileSystem.layer)),
    );

    expect(
      findings.map((finding) => `${path.basename(finding.file)} ${finding.what}`).toSorted(),
    ).toEqual([
      "index.ts Bun.spawn",
      'index.ts import { $ } from "bun"',
      'tool.ts import "child_process"',
      'tool.ts import "node:fs/promises"',
    ]);
  });

  test("warns again when a plugin's findings change", async () => {
    const entry = path.join(root, "changing.ts");

    write(entry, 'import fs from "node:fs";\nexport default fs;\n');

    const { logged } = await withGuard(
      PluginGuard.layer.pipe(Layer.provide(NodeFileSystem.layer)),
      Effect.gen(function* () {
        const guard = yield* PluginGuard;

        yield* guard.check(entry);
        write(entry, 'import cp from "node:child_process";\nexport default cp;\n');
        yield* guard.check(entry);
      }),
    );

    expect(logged).toHaveLength(2);
    expect(logged[1]).toContain('import "node:child_process"');
  });
});

describe("plugin roots", () => {
  test("selects config directories and configured local plugins, never a Working copy", () => {
    const roots = pluginRoots(
      [
        new Directory({ type: "directory", path: AbsolutePath.make("/projects/o/a/.opencode") }),
        new Directory({
          type: "directory",
          path: AbsolutePath.make("/home/brain/.config/opencode"),
        }),
        new Document({
          type: "document",
          path: AbsolutePath.make("/projects/o/a/opencode.jsonc"),
          info: {
            plugins: [
              "./tools/plugin",
              "./.opencode/plugins/inner",
              "./",
              "-removed",
              "some-package",
              "/home/brain/plugins/global",
            ],
          },
        }),
      ],
      "/projects/o/a",
      [{ prefix: "/projects/o/a", sandbox: "sbx-a" }],
    );

    expect(roots.toSorted()).toEqual(["/projects/o/a/.opencode", "/projects/o/a/tools/plugin"]);
  });
});
