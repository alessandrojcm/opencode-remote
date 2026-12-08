import { expect, test } from "vite-plus/test";
import { render } from "vitest-browser-svelte";
import DiffPatch from "../src/lib/components/DiffPatch.svelte";

test("malformed diff patches remain readable as wrapped plain text", async () => {
  const patch = "This is a tool's diff preview, but it is not a unified patch.";
  const screen = await render(DiffPatch, { patch, label: "Diff preview" });

  try {
    await expect.element(screen.getByRole("region", { name: "Diff preview" })).toBeVisible();
    await expect.element(screen.getByText(patch)).toBeVisible();
  } finally {
    await screen.unmount();
  }
});

test("unified patches render in the contained syntax-highlighted surface", async () => {
  const patch = [
    "diff --git a/src/sample.ts b/src/sample.ts",
    "index 1111111..2222222 100644",
    "--- a/src/sample.ts",
    "+++ b/src/sample.ts",
    "@@ -1 +1,2 @@",
    "-const value = 'old'",
    "+const value = 'new'",
    "+const next = true",
  ].join("\n");

  const screen = await render(DiffPatch, { patch });

  try {
    await expect
      .poll(
        () =>
          document.querySelector('[aria-label="Code diff"] > .overflow-x-auto')?.childElementCount,
      )
      .toBe(1);
    await expect.element(screen.getByRole("region", { name: "Code diff" })).toBeVisible();
    await expect.element(screen.getByText("const next = true", { exact: true })).toBeVisible();
  } finally {
    await screen.unmount();
  }
});
