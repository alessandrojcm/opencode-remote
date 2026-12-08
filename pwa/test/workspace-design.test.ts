import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import { SignInIdentity } from "../src/lib/session/identity.js";
import SessionWorkspace from "../src/lib/components/SessionWorkspace.svelte";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";
import { Model } from "@opencode/client/effect";
import { Schema } from "effect";

test("workspace navigation adapts to phone and desktop while appearance stays in place", async () => {
  await page.viewport(375, 812);
  localStorage.removeItem("remote-opencode:appearance");

  const brain = fixtureBrain();
  const modelRef = Schema.decodeUnknownSync(Model.Ref)({ providerID: "test", id: "model" });

  const alternateRef = Schema.decodeUnknownSync(Model.Ref)({
    providerID: "alternate",
    id: "model",
  });

  const testModel = Schema.decodeUnknownSync(Model.Info)({
    ...Model.Info.default(modelRef.providerID, modelRef.id),
    name: "Shared model",
    variants: [{ id: "fast" }],
  });

  const alternateModel = Schema.decodeUnknownSync(Model.Info)({
    ...Model.Info.default(alternateRef.providerID, alternateRef.id),
    name: "Shared model",
    variants: [{ id: "fast" }],
  });

  brain.models.push(
    Schema.encodeSync(Model.Info)(testModel),
    Schema.encodeSync(Model.Info)(alternateModel),
  );

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.poll(() => app.state.connection).toBe("live");
    await expect.element(screen.getByRole("heading", { name: "Routing review" })).toBeVisible();

    const sidebar = document.querySelector<HTMLElement>(".workspace-sidebar");
    expect(sidebar).not.toBeNull();
    expect(getComputedStyle(sidebar!).display).toBe("none");
    const sessions = screen.getByRole("button", { name: "Sessions", exact: true });
    const appearance = screen.getByRole("button", { name: "Switch to dark appearance" });
    await expect.element(sessions).toBeVisible();
    await expect.element(appearance).toBeVisible();
    expect(sessions.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
    expect(sessions.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

    await appearance.click();
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(true);
    await expect
      .element(screen.getByRole("button", { name: "Switch to light appearance" }))
      .toBeVisible();

    await screen.getByRole("button", { name: "Model", exact: true }).click();
    const modelDialog = page.getByRole("dialog", { name: "Choose a model" });
    await expect.element(modelDialog).toBeVisible();
    await modelDialog.getByRole("searchbox", { name: "Search models" }).fill("test/model#fast");
    await modelDialog.getByRole("button", { name: "Shared model · fast" }).click();
    await expect.element(modelDialog).not.toBeInTheDocument();
    await expect.poll(() => app.state.session?.model?.providerID).toBe("test");
    expect(app.state.session?.model?.variant).toBe("fast");

    await sessions.click();
    await expect.element(page.getByRole("dialog", { name: "Sessions" })).toBeVisible();
    await expect.element(page.getByRole("navigation", { name: "Sessions" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Routing review/ })).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();

    const composer = screen.getByRole("textbox", { name: "Message", exact: true });
    const composerElement = composer.element();
    expect(composerElement.getBoundingClientRect().bottom).toBeLessThanOrEqual(812);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);

    await page.viewport(1280, 800);
    await expect.poll(() => getComputedStyle(sidebar!).display).toBe("flex");
    expect(sidebar!.getBoundingClientRect().width).toBeGreaterThanOrEqual(240);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);

    const main = document.querySelector<HTMLElement>(".workspace-main");
    expect(main).not.toBeNull();
    const darkSurface = getComputedStyle(main!).backgroundColor;
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    const lightThemeButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to light appearance"]',
    );

    expect(lightThemeButton).not.toBeNull();
    lightThemeButton!.click();
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    expect(getComputedStyle(main!).backgroundColor).not.toBe(darkSurface);

    await page.viewport(375, 480);
    await expect
      .poll(() => document.querySelector("main")!.getBoundingClientRect().height)
      .toBe(480);
    expect(composerElement.getBoundingClientRect().bottom).toBeLessThanOrEqual(480);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
    expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(480);
  } finally {
    await screen.unmount();
    await app.dispose();
    localStorage.removeItem("remote-opencode:appearance");
    document.documentElement.classList.remove("dark");
    await page.viewport(1280, 720);
  }
});
