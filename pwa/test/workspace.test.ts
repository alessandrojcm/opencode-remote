import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import { SignInIdentity } from "../src/lib/session/identity.js";
import SessionWorkspace from "../src/lib/components/SessionWorkspace.svelte";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";

test("phone chat keeps the composer onscreen, with files and Sessions in dismissible sheets", async () => {
  await page.viewport(390, 844);
  const brain = fixtureBrain();
  brain.commands.push({ name: "review", description: "Review current changes" });
  brain.server.intercept = (request) => {
    if (new URL(request.url).pathname.endsWith("/api/fs/list"))
      return Response.json({
        location: { directory },
        data: [{ type: "file", path: "README.md" }],
      });
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect
      .element(screen.getByRole("textbox", { name: "Message", exact: true }))
      .toBeVisible();
    const composer = document.querySelector("textarea");
    expect(composer).not.toBeNull();
    expect(composer!.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight);
    await screen.getByRole("button", { name: "Files & changes", exact: true }).click();
    await expect.element(page.getByRole("dialog", { name: "Files & changes" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "README.md", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Sessions", exact: true }).click();
    await expect
      .element(page.getByRole("navigation", { name: "Sessions", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();

    // A reduced browser viewport exercises the same height update as VisualViewport.resize.
    await page.viewport(390, 480);
    await expect
      .poll(() => document.querySelector("main")!.getBoundingClientRect().height)
      .toBe(480);
    expect(composer!.getBoundingClientRect().bottom).toBeLessThanOrEqual(480);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
    expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(innerHeight);
    await screen.getByRole("textbox", { name: "Message", exact: true }).fill("/rev");
    await page.getByRole("option", { name: /\/review/ }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Message", exact: true }))
      .toHaveValue("/review ");
  } finally {
    await screen.unmount();
    await app.dispose();
    await page.viewport(1280, 720);
  }
});

test("streaming preserves the reader's place and Jump to latest resumes following", async () => {
  await page.viewport(390, 844);
  const brain = fixtureBrain();

  for (let index = 0; index < 12; index++)
    brain.messages.push({
      id: `msg_history_${index}`,
      type: "user",
      text: `Review ${index}\n${"A detailed task.\n".repeat(12)}`,
      time: { created: index + 2 },
    });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.poll(() => app.state.connection).toBe("live");
    const viewport = document.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
    await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
    viewport.scrollTop = 100;
    viewport.dispatchEvent(new Event("scroll"));
    await expect.element(screen.getByRole("button", { name: "Jump to latest" })).toBeVisible();
    brain.messages.push({
      id: "msg_new_output",
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "model" },
      time: { created: 99 },
      content: [{ type: "text", text: "The new response arrived while you were reading history." }],
    });
    await app.refresh();
    await expect.poll(() => app.state.messages.length).toBe(14);
    expect(viewport.scrollTop).toBeLessThan(150);
    await screen.getByRole("button", { name: "Jump to latest" }).click();
    await expect
      .poll(() => viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight)
      .toBeLessThan(8);
  } finally {
    await screen.unmount();
    await app.dispose();
    await page.viewport(1280, 720);
  }
});
