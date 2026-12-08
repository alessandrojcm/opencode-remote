import { expect, test } from "vite-plus/test";
import { render } from "vitest-browser-svelte";
import Transcript from "../src/lib/components/Transcript.svelte";
import Approvals from "../src/lib/components/Approvals.svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import { SignInIdentity } from "../src/lib/session/identity.js";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";

test("transcript shows expandable reasoning and readable tool activity with attachment chips", async () => {
  const brain = fixtureBrain();
  brain.messages.push(
    {
      id: "msg_assistant",
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "model" },
      time: { created: 2, completed: 4 },
      content: [
        {
          type: "reasoning",
          text: "I will inspect the command result before replying.",
          time: { created: 2, completed: 3 },
        },
        {
          type: "tool",
          id: "tool_bash",
          name: "bash",
          time: { created: 3, ran: 3, completed: 4 },
          state: {
            status: "completed",
            input: { command: "pnpm test" },
            content: [{ type: "text", text: "All checks passed." }],
            metadata: {},
          },
        },
        {
          type: "tool",
          id: "tool_edit",
          name: "edit",
          time: { created: 3, ran: 3, completed: 4 },
          state: {
            status: "completed",
            input: { path: "src/sample.ts" },
            content: [{ type: "text", text: "File updated." }],
            metadata: {
              files: [
                {
                  file: "src/sample.ts",
                  patch:
                    "diff --git a/src/sample.ts b/src/sample.ts\n--- a/src/sample.ts\n+++ b/src/sample.ts\n@@ -1 +1 @@\n-old\n+new",
                  additions: 1,
                  deletions: 1,
                  status: "modified",
                },
              ],
            },
          },
        },
        { type: "text", text: "The changes are verified." },
      ],
    },
    {
      id: "msg_attachment",
      type: "user",
      text: "Review this note",
      files: [
        {
          data: "",
          mime: "text/plain",
          source: { type: "inline" },
          name: "review-notes.txt",
        },
      ],
      time: { created: 5 },
    },
  );

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  await app.open({ directory, sessionID });
  await expect
    .poll(() => app.state.messages.some((message) => message.id === "msg_assistant"))
    .toBe(true);
  const screen = await render(Transcript, { app });

  try {
    await screen.getByRole("button", { name: "Expand reasoning" }).click();
    await expect
      .element(screen.getByText("I will inspect the command result before replying."))
      .toBeVisible();
    await expect.element(screen.getByText("review-notes.txt")).toBeVisible();
    await expect.element(screen.getByText("Run command")).toBeVisible();
    await screen.getByText("Run command").click();
    await expect.element(screen.getByText("All checks passed.")).toBeVisible();
    await expect.element(screen.getByText("The changes are verified.")).toBeVisible();
    await screen.getByText("Edit file", { exact: true }).click();
    await expect
      .element(screen.getByRole("region", { name: "Diff for src/sample.ts" }))
      .toBeVisible();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("historical failed turns preserve provider error details and safe next steps", async () => {
  const brain = fixtureBrain();
  const providerError = "Authentication was rejected for the selected model.";
  brain.messages.push({
    id: "msg_provider_error",
    type: "idle",
    outcome: "failed",
    error: { type: "provider.auth400", message: providerError },
    time: { created: 5 },
  });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  await app.open({ directory, sessionID });
  await expect
    .poll(() => app.state.messages.some((message) => message.id === "msg_provider_error"))
    .toBe(true);
  const screen = await render(Transcript, { app });

  try {
    await expect.element(screen.getByText("Turn failed · provider.auth400")).toBeVisible();
    await expect.element(screen.getByText(providerError)).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Check the provider's authentication and model access before sending another request.",
        ),
      )
      .toBeVisible();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("approval forms retain answers and explain how to retry after a failed send", async () => {
  const brain = fixtureBrain();
  brain.permissions.push({ id: "per_one", sessionID, action: "bash", resources: ["pnpm test"] });
  brain.forms.push({
    id: "frm_one",
    sessionID,
    title: "Choose test coverage",
    fields: [
      {
        key: "scope",
        title: "Coverage",
        type: "string",
        required: true,
        options: [
          { value: "unit", label: "Unit tests" },
          { value: "browser", label: "Browser tests" },
        ],
      },
      { key: "notes", title: "Notes", type: "string" },
    ],
  });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  await app.open({ directory, sessionID });
  await expect.poll(() => app.state.forms.length).toBe(1);
  const screen = await render(Approvals, { app });

  try {
    await screen.getByRole("combobox", { name: "Coverage" }).selectOptions("browser");
    await screen.getByRole("textbox", { name: "Notes" }).fill("Keep the browser regression");
    brain.server.intercept = (request) =>
      request.url.includes("/form/frm_one/reply")
        ? new Response("The Brain is temporarily unavailable.", { status: 503 })
        : undefined;
    await screen.getByRole("button", { name: "Send answer" }).click();

    await expect
      .element(
        screen.getByText(
          "Your answers are still here. Check the connection and send them again when it is live.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByRole("combobox", { name: "Coverage" })).toHaveValue("browser");
    await expect
      .element(screen.getByRole("textbox", { name: "Notes" }))
      .toHaveValue("Keep the browser regression");
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("unknown tools keep their full input and offer an explicit full-output disclosure", async () => {
  const brain = fixtureBrain();
  const longOutput = `${"x".repeat(12000)} FULL OUTPUT SENTINEL`;
  brain.messages.push({
    id: "msg_tool",
    type: "assistant",
    agent: "build",
    model: { providerID: "test", id: "model" },
    time: { created: 2, completed: 4 },
    content: [
      {
        type: "tool",
        id: "tool_custom",
        name: "custom_resource",
        time: { created: 2, ran: 3, completed: 4 },
        state: {
          status: "completed",
          input: { resource: "user-selected data", max_results: 25 },
          content: [{ type: "text", text: longOutput }],
          metadata: {},
        },
      },
    ],
  });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  await app.open({ directory, sessionID });
  await expect
    .poll(() => app.state.messages.some((message) => message.id === "msg_tool"))
    .toBe(true);
  const screen = await render(Transcript, { app });

  try {
    await screen.getByRole("button", { name: "Expand Custom Resource tool activity" }).click();
    await screen.getByText("Full tool input").click();
    await expect.element(screen.getByText(/user-selected data/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Show full output" })).toBeVisible();
    await screen.getByRole("button", { name: "Show full output" }).click();
    await expect.element(screen.getByText(/FULL OUTPUT SENTINEL/)).toBeVisible();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});
