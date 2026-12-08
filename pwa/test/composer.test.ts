import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-svelte";
import Composer from "../src/lib/components/Composer.svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import { SignInIdentity } from "../src/lib/session/identity.js";
import { MAX_GATEWAY_BODY_BYTES } from "../src/lib/session/composer.js";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";

async function openComposer(extraSkills = 0) {
  const brain = fixtureBrain();
  brain.commands.push({ name: "review", description: "Review the current changes" });
  brain.skills.push({
    id: "review-skill",
    name: "Review skill",
    description: "Review repository changes",
    path: `${directory}/.opencode/skills/review/SKILL.md`,
    content: "review guidance",
  });
  const skill = brain.skills[0]!;

  for (let index = 0; index < extraSkills; index++)
    brain.skills.push({ ...skill, id: `skill-${index}`, name: `Skill ${index}` });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  await app.open({ directory, sessionID });
  await expect.poll(() => app.state.session?.id).toBe(sessionID);
  await expect.poll(() => app.state.commands.map((command) => command.name)).toContain("review");

  const screen = await render(Composer, { app });

  return {
    app,
    brain,
    screen,
    dispose: async () => {
      await screen.unmount();
      await app.dispose();
    },
  };
}

function captureBodies(brain: ReturnType<typeof fixtureBrain>) {
  let promptBody: unknown;
  let commandBody: unknown;
  let promptBodyText = "";
  const intercept = brain.server.intercept;
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/prompt")) {
      void request
        .clone()
        .json()
        .then((body) => {
          promptBody = body;
        });
      void request
        .clone()
        .text()
        .then((body) => {
          promptBodyText = body;
        });
    }

    if (request.method === "POST" && path.endsWith("/command"))
      void request
        .clone()
        .json()
        .then((body) => {
          commandBody = body;
        });

    return intercept?.(request);
  };

  return {
    get promptBody() {
      return promptBody;
    },
    get commandBody() {
      return commandBody;
    },
    get promptBodyText() {
      return promptBodyText;
    },
  };
}

test("slash commands dispatch only supported commands; ordinary text stays a prompt", async () => {
  await page.viewport(1280, 720);
  const { app, brain, screen, dispose } = await openComposer();
  const captured = captureBodies(brain);
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("/rev");
    await screen.getByRole("option", { name: /\/review/ }).click();
    await textbox.fill("/review inspect the change");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect
      .poll(() => captured.commandBody)
      .toMatchObject({
        name: "review",
        text: "inspect the change",
      });
    expect(
      brain.requests.filter((request) => new URL(request.url).pathname.endsWith("/prompt")),
    ).toHaveLength(0);

    await textbox.fill("Explain why /review is available");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect
      .poll(() => captured.promptBody)
      .toMatchObject({ text: "Explain why /review is available" });

    const submittedRequests = brain.requests.filter((request) => {
      const path = new URL(request.url).pathname;

      return path.endsWith("/prompt") || path.endsWith("/command");
    });

    await textbox.fill("/not-installed value");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect.element(screen.getByText(/is not available/)).toBeVisible();
    expect(
      brain.requests.filter((request) => {
        const path = new URL(request.url).pathname;

        return path.endsWith("/prompt") || path.endsWith("/command");
      }),
    ).toHaveLength(submittedRequests.length);
    await expect.element(textbox).toHaveValue("/not-installed value");
    expect(app.state.pending).toBe(false);
  } finally {
    await dispose();
    await page.viewport(1280, 720);
  }
});

test("skill picker and inline file search send structured context with mention ranges", async () => {
  const { brain, screen, dispose } = await openComposer();
  let fileQuery = "";
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/fs/find")) {
      fileQuery = url.searchParams.get("query") ?? "";

      return Response.json({
        location: { directory },
        data: [{ path: "README.md", type: "file" }],
      });
    }
  };

  const captured = captureBodies(brain);
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await screen.getByRole("button", { name: "Add context" }).click();
    await page.getByRole("menuitem", { name: "Skills", exact: true }).click();
    await screen.getByRole("button", { name: /Review skill/ }).click();
    await screen.getByRole("button", { name: "Remove @review-skill", exact: true }).click();
    await expect
      .element(screen.getByRole("list", { name: "Attached context" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: /Review skill/ }).click();
    await textbox.fill("Review @README");
    await screen.getByRole("option", { name: /@README\.md/ }).click();
    await expect.element(textbox).toHaveValue("Review @README.md");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect
      .poll(() => captured.promptBody)
      .toMatchObject({
        text: "Review @README.md",
        skills: [{ id: "review-skill" }],
        files: [
          {
            uri: "file:///projects/one/README.md",
            name: "README.md",
            mention: { start: 7, end: 17, text: "@README.md" },
          },
        ],
      });
    expect(fileQuery).toBe("README");
  } finally {
    await dispose();
  }
});

test("bare @ offers Working copy files before a filename is typed", async () => {
  const { brain, screen, dispose } = await openComposer(15);
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/fs/find"))
      return Response.json({ location: { directory }, data: [] });

    if (url.pathname.endsWith("/fs/list") && url.searchParams.get("path") === ".")
      return Response.json({
        location: { directory },
        data: [
          { path: "src/", type: "directory" },
          { path: "README.md", type: "file" },
        ],
      });
  };

  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("@");
    await expect
      .poll(
        () => brain.requests.some((request) => new URL(request.url).pathname.endsWith("/fs/list")),
        { timeout: 1_000 },
      )
      .toBe(true);
    await expect.element(screen.getByRole("option", { name: /@src\// })).not.toBeInTheDocument();
    await screen.getByRole("option", { name: /@README\.md/ }).click();
    await expect.element(textbox).toHaveValue("@README.md");
    await expect
      .element(screen.getByRole("button", { name: "Remove README.md", exact: true }))
      .toBeVisible();

    const listed = brain.requests.find((request) =>
      new URL(request.url).pathname.endsWith("/fs/list"),
    );

    expect(new URL(listed!.url).searchParams.get("location[directory]")).toBe(directory);
    expect(
      brain.requests.some((request) => new URL(request.url).pathname.endsWith("/prompt")),
    ).toBe(false);
  } finally {
    await dispose();
  }
});

test("fuzzy file matches remain selectable by keyboard and send structured context", async () => {
  const { brain, screen, dispose } = await openComposer();
  brain.server.intercept = (request) => {
    if (new URL(request.url).pathname.endsWith("/fs/find"))
      return Response.json({
        location: { directory },
        data: [{ path: "README.md", type: "file" }],
      });
  };

  const captured = captureBodies(brain);
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("Read @rdm");
    await expect.element(screen.getByRole("option", { name: /@README\.md/ })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("Read @README.md");
    expect(captured.promptBody).toBeUndefined();
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => captured.promptBody)
      .toMatchObject({
        text: "Read @README.md",
        files: [
          {
            uri: "file:///projects/one/README.md",
            name: "README.md",
            mention: { start: 5, end: 15, text: "@README.md" },
          },
        ],
      });

    const searched = brain.requests.find((request) =>
      new URL(request.url).pathname.endsWith("/fs/find"),
    );

    const url = new URL(searched!.url);
    expect(url.searchParams.get("query")).toBe("rdm");
    expect(url.searchParams.get("type")).toBe("file");
    expect(url.searchParams.get("location[directory]")).toBe(directory);
  } finally {
    await dispose();
  }
});

test("the explicit @file picker keeps its search and attachment flow", async () => {
  const { brain, screen, dispose } = await openComposer();
  brain.server.intercept = (request) => {
    if (new URL(request.url).pathname.endsWith("/fs/list"))
      return Response.json({
        location: { directory },
        data: [{ path: "README.md", type: "file" }],
      });
  };

  const captured = captureBodies(brain);
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await screen.getByRole("button", { name: "Add context" }).click();
    await page.getByRole("menuitem", { name: "@file", exact: true }).click();
    await screen.getByRole("button", { name: "@README.md" }).click();
    await textbox.fill("Review the selected file");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect
      .poll(() => captured.promptBody)
      .toMatchObject({
        text: "Review the selected file",
        files: [{ uri: "file:///projects/one/README.md", name: "README.md" }],
        agents: [],
        skills: [],
      });
  } finally {
    await dispose();
  }
});

test("edited mentions are rebased to command arguments and builtins do not discard attached drafts", async () => {
  const { brain, screen, dispose } = await openComposer();
  brain.server.intercept = (request) => {
    if (new URL(request.url).pathname.endsWith("/fs/find"))
      return Response.json({
        location: { directory },
        data: [{ path: "README.md", type: "file" }],
      });
  };

  const captured = captureBodies(brain);
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("Read @README");
    await screen.getByRole("option", { name: /@README\.md/ }).click();
    await textbox.fill("/review Please read @README.md");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => captured.commandBody)
      .toMatchObject({
        name: "review",
        text: "Please read @README.md",
        files: [{ mention: { start: 12, end: 22, text: "@README.md" } }],
      });
    await textbox.fill("/compact keep this note");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect.element(screen.getByText(/Use \/compact by itself/)).toBeVisible();
    await expect.element(textbox).toHaveValue("/compact keep this note");
    await textbox.fill("/compact");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() =>
        brain.requests.some((request) => new URL(request.url).pathname.endsWith("/compact")),
      )
      .toBe(true);
  } finally {
    await dispose();
  }
});

test("late file search results cannot replace suggestions for a newer query", async () => {
  const { brain, screen, dispose } = await openComposer();
  const pending = new Map<string, (response: Response) => void>();
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (!url.pathname.endsWith("/fs/find")) return;

    return new Promise<Response>((resolve) => {
      pending.set(url.searchParams.get("query") ?? "", resolve);
    });
  };

  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("@first");
    await expect.poll(() => pending.has("first")).toBe(true);
    await textbox.fill("@second");
    await expect.poll(() => pending.has("second")).toBe(true);
    pending.get("second")?.(
      Response.json({ location: { directory }, data: [{ path: "second.ts", type: "file" }] }),
    );
    await expect.element(screen.getByRole("option", { name: /@second\.ts/ })).toBeVisible();
    pending.get("first")?.(
      Response.json({ location: { directory }, data: [{ path: "first.ts", type: "file" }] }),
    );
    await expect.element(screen.getByRole("option", { name: /@second\.ts/ })).toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: /@first\.ts/ }))
      .not.toBeInTheDocument();
  } finally {
    await dispose();
  }
});

test("file search shows pending, empty and failed states without offering stale files", async () => {
  await page.viewport(1280, 720);
  const { brain, screen, dispose } = await openComposer();
  const pending = new Map<string, (response: Response) => void>();
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (!url.pathname.endsWith("/fs/find")) return;

    return new Promise<Response>((resolve) => {
      pending.set(url.searchParams.get("query") ?? "", resolve);
    });
  };

  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("@one");
    await expect.element(screen.getByText("Finding files…", { exact: true })).toBeVisible();
    await expect.poll(() => pending.has("one")).toBe(true);
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("@one");
    expect(
      brain.requests.some((request) => new URL(request.url).pathname.endsWith("/prompt")),
    ).toBe(false);
    pending.get("one")?.(
      Response.json({ location: { directory }, data: [{ path: "README.md", type: "file" }] }),
    );
    await expect.element(screen.getByRole("option", { name: /@README\.md/ })).toBeVisible();
    await textbox.fill("@two");
    await expect.element(screen.getByText("Finding files…", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: /@README\.md/ }))
      .not.toBeInTheDocument();
    await expect.poll(() => pending.has("two")).toBe(true);
    pending.get("two")?.(Response.json({ location: { directory }, data: [] }));
    await expect.element(screen.getByText("No matching files, skills or agents.")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("listbox", { name: "Context suggestions" }))
      .not.toBeInTheDocument();
    await textbox.fill("@bad");
    await expect.poll(() => pending.has("bad")).toBe(true);
    pending.get("bad")?.(new Response("Search unavailable", { status: 500 }));
    await expect
      .element(screen.getByText("Could not find files. Keep typing or use @file."))
      .toBeVisible();
  } finally {
    for (const resolve of pending.values())
      resolve(Response.json({ location: { directory }, data: [] }));
    await dispose();
    await page.viewport(1280, 720);
  }
});

test("Enter sends on desktop, while phone Enter and Shift+Enter keep a newline", async () => {
  const { brain, screen, dispose } = await openComposer();
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await page.viewport(1280, 720);
    await textbox.fill("Desktop turn");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() =>
        brain.requests.filter((request) => new URL(request.url).pathname.endsWith("/prompt")),
      )
      .toHaveLength(1);

    await page.viewport(390, 844);
    await textbox.fill("Phone line");
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("Phone line\n");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(textbox).toHaveValue("Phone line\n\n");
    await expect
      .poll(() =>
        brain.requests.filter((request) => new URL(request.url).pathname.endsWith("/prompt")),
      )
      .toHaveLength(1);
  } finally {
    await dispose();
    await page.viewport(1280, 720);
  }
});

test("a failed send retains the draft while the composer blocks a concurrent submit", async () => {
  const { brain, screen, dispose } = await openComposer();
  let promptCount = 0;
  let finishResponse: (response: Response) => void = () => {};

  brain.server.intercept = (request) => {
    if (new URL(request.url).pathname.endsWith("/prompt")) {
      promptCount++;

      return new Promise<Response>((resolve) => {
        finishResponse = resolve;
      });
    }
  };

  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await textbox.fill("Keep this request");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect.element(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    expect(promptCount).toBe(1);
    finishResponse(new Response("Unavailable", { status: 503 }));
    await expect.element(textbox).toHaveValue("Keep this request");
    await expect
      .element(screen.getByText("Could not send. Your draft is still here."))
      .toBeVisible();
    expect(promptCount).toBe(1);
  } finally {
    await dispose();
  }
});

test("local image attachments fit the gateway body limit and oversized combined drafts stay local", async () => {
  const { brain, screen, dispose } = await openComposer();
  const captured = captureBodies(brain);
  const fileInput = screen.getByLabelText("Attach images or text files");
  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await userEvent.upload(fileInput, [
      new File([new Uint8Array([1, 2, 3, 4])], "small.png", { type: "image/png" }),
      new File(["# hello"], "notes.md"),
    ]);
    await textbox.fill("Describe this image");
    await screen.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => captured.promptBodyText.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(captured.promptBodyText).byteLength).toBeLessThanOrEqual(
      MAX_GATEWAY_BODY_BYTES,
    );
    await expect
      .poll(() => captured.promptBody)
      .toMatchObject({
        files: [
          { name: "small.png", uri: expect.stringContaining("data:image/png;base64,") },
          { name: "notes.md", uri: expect.stringContaining("data:text/markdown;base64,") },
        ],
      });

    await userEvent.upload(
      fileInput,
      new File([new Uint8Array(700 * 1_024)], "large.png", { type: "image/png" }),
    );
    await textbox.fill("x".repeat(120_000));

    const promptCount = brain.requests.filter((request) =>
      new URL(request.url).pathname.endsWith("/prompt"),
    ).length;

    await screen.getByRole("button", { name: "Send" }).click();
    await expect.element(screen.getByText(/1 MiB request limit/)).toBeVisible();
    expect(
      brain.requests.filter((request) => new URL(request.url).pathname.endsWith("/prompt")),
    ).toHaveLength(promptCount);
    await expect.element(textbox).toHaveValue("x".repeat(120_000));
  } finally {
    await dispose();
  }
});

test("shell mode sends a Sandbox command without treating it as a prompt", async () => {
  const { brain, screen, dispose } = await openComposer();
  let shellBody: unknown;
  brain.server.intercept = (request) => {
    if (new URL(request.url).pathname.endsWith("/shell"))
      void request
        .clone()
        .json()
        .then((body) => {
          shellBody = body;
        });
  };

  const textbox = screen.getByRole("textbox", { name: "Message" });

  try {
    await screen.getByRole("button", { name: "Add context" }).click();
    await page.getByRole("menuitem", { name: "Run shell command", exact: true }).click();
    await textbox.fill("pwd && ls");
    await screen.getByRole("button", { name: "Run" }).click();
    await expect.poll(() => shellBody).toMatchObject({ command: "pwd && ls" });
    expect(
      brain.requests.filter((request) => new URL(request.url).pathname.endsWith("/prompt")),
    ).toHaveLength(0);
  } finally {
    await dispose();
  }
});
