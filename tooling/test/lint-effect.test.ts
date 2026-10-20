import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { findSuppressions } from "../lint-effect.ts";

test("reports every ast-grep-ignore comment, including the file-level form", () => {
  const root = mkdtempSync(resolve(tmpdir(), "remote-opencode-lint-effect-"));

  try {
    mkdirSync(resolve(root, "src/nested"), { recursive: true });
    writeFileSync(resolve(root, "src/file.ts"), "// ast-grep-ignore\n\nexport const a = 1;\n");
    writeFileSync(
      resolve(root, "src/nested/line.ts"),
      "export const b = 1;\n// ast-grep-ignore: effect-no-promise\nexport const c = Promise.resolve(b);\n",
    );
    writeFileSync(
      resolve(root, "src/marked.ts"),
      "// effect-boundary: Worker fetch handlers are Promise-based\nexport const d = 1;\n",
    );
    writeFileSync(resolve(root, "src/notes.md"), "ast-grep-ignore in prose is not code\n");

    expect(findSuppressions(root, ["src"]).toSorted()).toEqual([
      "src/file.ts:1",
      "src/nested/line.ts:2",
    ]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
