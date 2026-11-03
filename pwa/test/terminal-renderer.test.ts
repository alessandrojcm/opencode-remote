import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  createTerminalRenderer,
  type TerminalSearchState,
} from "../src/lib/session/terminal-renderer.js";

test("Ghostty terminal renders retained output and routes input, resize and find", async () => {
  const host = document.createElement("div");
  host.setAttribute("aria-label", "Terminal input and output");
  host.style.width = "720px";
  host.style.height = "320px";
  document.body.append(host);

  let input = "";
  let searchState: TerminalSearchState | undefined;
  const sizes: Array<[number, number]> = [];

  const terminal = await createTerminalRenderer(host, {
    onData: (data) => {
      input += data;
    },
    onResize: (cols, rows) => {
      sizes.push([cols, rows]);
    },
    onSearchChange: (state) => {
      searchState = state;
    },
  });

  try {
    expect(host.querySelector("textarea")).not.toBeNull();
    await expect
      .element(page.getByRole("textbox", { name: "Terminal input and output" }))
      .toBeVisible();
    await expect.poll(() => sizes.length).toBeGreaterThan(0);

    terminal.write("build ready\r\n");
    await expect.element(page.getByText("build ready", { exact: true })).toBeVisible();
    const originalBackground = host.style.getPropertyValue("--term-bg");
    document.documentElement.classList.add("dark");
    await expect.poll(() => host.style.getPropertyValue("--term-bg")).not.toBe(originalBackground);
    await expect.element(page.getByText("build ready", { exact: true })).toBeVisible();
    document.documentElement.classList.remove("dark");
    await expect.poll(() => host.style.getPropertyValue("--term-bg")).toBe(originalBackground);
    terminal.search("build");
    await expect.poll(() => searchState?.count).toBe(1);

    terminal.focus();
    await userEvent.keyboard("pwd{Enter}");
    await expect.poll(() => input).toContain("pwd\r");
  } finally {
    terminal.destroy();
    expect(host.childElementCount).toBe(0);
    host.remove();
    document.documentElement.classList.remove("dark");
  }
});
