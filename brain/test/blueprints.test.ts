import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { Blueprints } from "../src/lifecycle/blueprints.ts";

const root = mkdtempSync(path.join(tmpdir(), "blueprints-"));
const directory = path.join(root, "blueprints");

afterAll(() => rmSync(root, { recursive: true, force: true }));

mkdirSync(directory);

writeFileSync(
  path.join(directory, "node.kdl"),
  'blueprint "node" schema=1 { name "Node"; input "V" default="26"; install "echo $BP_V" }',
);

writeFileSync(
  path.join(directory, "broken.kdl"),
  'blueprint "broken" schema=1 { name "Broken"; install "if then" }',
);

writeFileSync(
  path.join(directory, "other.kdl"),
  'blueprint "mismatch" schema=1 { name "X"; install "" }',
);

writeFileSync(path.join(directory, "README.md"), "not a Blueprint");

const run = <A, E>(effect: Effect.Effect<A, E, Blueprints>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(Blueprints.layer(directory).pipe(Layer.provide(NodeServices.layer))),
    ),
  );

describe("Blueprints", () => {
  test("lists every manifest with its version or issues", async () => {
    const entries = await run(Effect.flatMap(Blueprints, (blueprints) => blueprints.list));

    expect(entries.map((entry) => entry.id)).toEqual(["broken", "node", "other"]);

    const [broken, node, other] = entries;

    expect(node && "version" in node ? node.version : undefined).toMatch(/^[a-f0-9]{64}$/);
    expect(broken && "issues" in broken ? broken.issues : []).toEqual([
      { field: "install", message: "Invalid shell syntax at line 1" },
    ]);
    expect(other && "issues" in other ? other.issues.map((each) => each.field) : []).toEqual([
      "blueprint",
    ]);
  });

  test("a missing Blueprint is an issue, not a failure", async () => {
    expect(await run(Effect.flatMap(Blueprints, (blueprints) => blueprints.get("python")))).toEqual(
      { id: "python", issues: [{ field: "file", message: "Blueprint not found" }] },
    );
    expect(
      await run(Effect.flatMap(Blueprints, (blueprints) => blueprints.get("../node"))),
    ).toMatchObject({ issues: [{ message: "Blueprint not found" }] });
  });

  test("checks script syntax without running it", async () => {
    const marker = path.join(root, "ran");

    const check = (script: string) =>
      run(Effect.flatMap(Blueprints, (blueprints) => blueprints.checkScript("script", script)));

    expect(await check(`touch ${marker}\n./scripts/setup.sh`)).toEqual([]);
    expect(await check("echo ok\nfi")).toEqual([
      { field: "script", message: "Invalid shell syntax at line 2" },
    ]);
    expect(existsSync(marker)).toBe(false);
  });
});
