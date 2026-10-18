import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-svelte";
import ButtonHarness from "./fixtures/ButtonHarness.svelte";

test("shadcn Button forwards clicks to rune-backed state", async () => {
  const screen = await render(ButtonHarness);
  const button = screen.getByRole("button", { name: "Increment" });

  await button.click();
  await button.click();

  await expect.element(screen.getByRole("status", { name: "Count" })).toHaveTextContent("2");
});

test("shadcn Button supports keyboard focus and activation", async () => {
  const screen = await render(ButtonHarness);
  const button = screen.getByRole("button", { name: "Increment" });

  await userEvent.keyboard("{Tab}");
  await expect.element(button).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard(" ");

  await expect.element(screen.getByRole("status", { name: "Count" })).toHaveTextContent("2");
});

test("disabled shadcn Button cannot be activated by the keyboard", async () => {
  const screen = await render(ButtonHarness, { disabled: true });
  const button = screen.getByRole("button", { name: "Increment" });

  await expect.element(button).toBeDisabled();
  await userEvent.keyboard("{Tab}{Enter} ");

  await expect.element(button).not.toHaveFocus();
  await expect.element(screen.getByRole("status", { name: "Count" })).toHaveTextContent("0");
});
