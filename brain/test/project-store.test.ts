import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Exit, Layer } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { ProjectStore, type ProjectRecord } from "../src/lifecycle/project-store.ts";

const root = mkdtempSync(path.join(tmpdir(), "project-store-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const record: ProjectRecord = {
  id: "p-1",
  repository: "https://github.com/o/a",
  directory: "/projects/o/a",
  createdAt: 1,
  setup: { revision: 1, blueprint: "node", inputs: { A: "1" }, script: "" },
  secretsConnector: false,
  sandbox: { name: "sbx-a-1", generation: 1, available: true },
  captured: null,
  scripts: { install: null, setup: null },
  operation: null,
  resources: [{ kind: "sprite", name: "sbx-a-1", state: "created" }],
};

let files = 0;

const layers: readonly [string, () => Layer.Layer<ProjectStore>][] = [
  [
    "layer",
    () =>
      ProjectStore.layer(path.join(root, `${++files}`, "projects.json")).pipe(
        Layer.provide(NodeFileSystem.layer),
      ),
  ],
  ["layerMemory", () => ProjectStore.layerMemory()],
];

describe.each(layers)("ProjectStore.%s", (_, layer) => {
  test("starts empty and returns what was saved", async () => {
    const loaded = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* ProjectStore;
        const before = yield* store.load;

        yield* store.save([record]);

        return [before, yield* store.load];
      }).pipe(Effect.provide(layer())),
    );

    expect(loaded).toEqual([[], [record]]);
  });
});

describe("ProjectStore.layer", () => {
  test("a corrupt file fails loudly rather than reading as no Projects", async () => {
    const file = path.join(root, "corrupt.json");

    writeFileSync(file, "{");

    const exit = await Effect.runPromiseExit(
      Effect.flatMap(ProjectStore, (store) => store.load).pipe(
        Effect.provide(ProjectStore.layer(file).pipe(Layer.provide(NodeFileSystem.layer))),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });
});
