import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-svelte";
import { Agent, Model } from "@opencode/client/effect";
import { Schema } from "effect";
import SessionWorkspace from "../src/lib/components/SessionWorkspace.svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import { SignInIdentity } from "../src/lib/session/identity.js";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";

test("chat hierarchy, context menus and model search remain usable in both themes and viewport sizes", async () => {
  localStorage.removeItem("remote-opencode:appearance");
  const brain = fixtureBrain();
  const ref = Model.Ref.parse("test/coding-model");
  brain.models.push(Schema.encodeSync(Model.Info)(Model.Info.default(ref.providerID, ref.id)));
  brain.agents.push(Schema.encodeSync(Agent.Info)(Agent.Info.default(Agent.ID.make("build"))));
  brain.messages.splice(
    0,
    brain.messages.length,
    {
      id: "msg_review",
      type: "user",
      time: { created: 1 },
      text: "Review the reconnect flow when I return to the chat from my phone.",
    },
    {
      id: "msg_result",
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "coding-model" },
      time: { created: 2, completed: 12 },
      content: [
        {
          type: "reasoning",
          text: "I’ll check visibility changes and how a fresh snapshot reconciles the live stream.",
          time: { created: 2, completed: 3 },
        },
        {
          type: "tool",
          id: "tool_read",
          name: "read",
          time: { created: 3, ran: 3, completed: 6 },
          state: {
            status: "completed",
            input: { path: "pwa/src/lib/session/live.ts" },
            metadata: {},
            content: [
              { type: "text", text: "The live stream reconnects after the page becomes visible." },
            ],
          },
        },
        {
          type: "text",
          text: "The reconnect path preserves the conversation. A fresh snapshot restores messages, tool results, and any approvals you missed.\n\n### What I checked\n- Backgrounding closes the volatile stream, not the agent turn.\n- Returning fetches authoritative state before applying new deltas.\n- File changes stay attached to the selected Working copy.\n\n```ts\nawait session.visible(true)\n```",
        },
      ],
    },
  );

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  await page.viewport(1280, 800);
  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.poll(() => app.state.connection).toBe("live");
    await document.fonts.ready;
    await expect.element(screen.getByText("What I checked", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Message", exact: true }))
      .toBeVisible();
    await page.screenshot({ path: ".vitest/artifacts/workspace-desktop-light.png" });
    await screen.getByRole("button", { name: "Switch to dark appearance" }).click();
    const highlightedCode = document.querySelector("pre.shiki");
    expect(highlightedCode).not.toBeNull();
    const darkCodeBackground = getComputedStyle(highlightedCode!).backgroundColor;
    await page.screenshot({ path: ".vitest/artifacts/workspace-desktop-dark.png" });
    await page.viewport(390, 844);
    await page.screenshot({ path: ".vitest/artifacts/workspace-phone-dark.png" });
    await screen.getByRole("button", { name: "Switch to light appearance" }).click();
    expect(getComputedStyle(highlightedCode!).backgroundColor).not.toBe(darkCodeBackground);
    await page.screenshot({ path: ".vitest/artifacts/workspace-phone-light.png" });
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);

    const message = screen.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Keep this draft while I choose a model");
    await screen.getByRole("button", { name: "Model", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search models", exact: true }).fill("coding");
    await userEvent.keyboard("{Enter}");
    expect(
      brain.requests.some((request) => new URL(request.url).pathname.endsWith("/prompt")),
    ).toBe(false);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(screen.getByRole("button", { name: "Model", exact: true })).toHaveFocus();
    await expect.element(message).toHaveValue("Keep this draft while I choose a model");
  } finally {
    await screen.unmount();
    await app.dispose();
    localStorage.removeItem("remote-opencode:appearance");
    document.documentElement.classList.remove("dark");
    await page.viewport(1280, 720);
  }
});
