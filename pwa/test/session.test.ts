import { expect, test } from "vite-plus/test";
import { render } from "vitest-browser-svelte";
import SessionWorkspace from "../src/lib/components/SessionWorkspace.svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import { fixtureBrain, directory, sessionID } from "./fixtures/brain.js";
import { Agent, Model } from "@opencode/client/effect";
import { Schema } from "effect";
import { SignInIdentity } from "../src/lib/session/identity.js";
import { clientVersion } from "../src/lib/session/version.js";
import { page } from "vite-plus/test/browser";

test("the root offers Project selection without assuming the first OpenCode Project is routed", async () => {
  await page.viewport(390, 844);
  const brain = fixtureBrain();
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/project"))
      return Response.json([
        {
          id: "brain_install",
          canonical: "/home/sprite/remote-opencode",
          sandboxes: [],
          time: { created: 1, updated: 1, active: 1 },
        },
        {
          id: "project_one",
          canonical: directory,
          sandboxes: [],
          time: { created: 1, updated: 1, active: 1 },
        },
      ]);

    if (url.searchParams.get("location[directory]") === "/home/sprite/remote-opencode")
      return new Response("Forbidden", { status: 403 });
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory: "" } });

  try {
    await screen.getByRole("button", { name: "Sessions", exact: true }).click();
    await expect
      .element(page.getByRole("combobox", { name: "Working copy", exact: true }))
      .toBeVisible();
    await page
      .getByRole("combobox", { name: "Working copy", exact: true })
      .selectOptions(directory);
    await expect.element(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
    await app.open({ directory: "/home/sprite/remote-opencode" });
    await expect
      .element(screen.getByText("This Working copy is not available. Choose another Project."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Sessions", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Working copy", exact: true })
      .selectOptions(directory);
    await expect.element(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
  } finally {
    await screen.unmount();
    await app.dispose();
    await page.viewport(1280, 720);
  }
});

test("User reads a Project Session, sends a prompt and explicitly interrupts the turn", async () => {
  const brain = fixtureBrain();

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect
      .element(screen.getByText("Review the routing boundary", { exact: true }))
      .toBeVisible();
    await screen.getByRole("textbox", { name: "Message" }).fill("Check remote process cleanup");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .element(screen.getByText("Check remote process cleanup", { exact: true }))
      .toBeVisible();
    await expect.poll(() => brain.running).toBe(true);
    await screen.getByRole("button", { name: "Interrupt" }).click();
    await expect.poll(() => brain.running).toBe(false);
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("hiding aborts SSE without interrupting work; returning re-fetches authoritative state", async () => {
  const brain = fixtureBrain();

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  try {
    await app.open({ directory, sessionID });
    await expect.poll(() => brain.connections).toBe(1);
    await expect.poll(() => app.state.connection).toBe("live");
    expect(await app.send("Continue while away")).toBe(true);
    await app.visible(false);
    await expect.poll(() => brain.connections).toBe(0);
    expect(brain.running).toBe(true);
    brain.messages.push({
      id: "msg_away",
      type: "user",
      text: "State written while away",
      time: { created: 4 },
    });
    await app.visible(true);
    await expect
      .poll(() => app.state.messages.some((message) => message.id === "msg_away"))
      .toBe(true);
    expect(brain.requests.some((request) => request.url.includes("/interrupt"))).toBe(false);
  } finally {
    await app.dispose();
  }
});

test("stream end and transient 5xx recover with a fresh snapshot after server.connected", async () => {
  const brain = fixtureBrain();

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  let failures = 2;

  try {
    await app.open({ directory, sessionID });
    await expect.poll(() => app.state.connection).toBe("live");
    brain.server.intercept = (request) => {
      if (request.url.endsWith("/api/event") && failures-- > 0)
        return new Response("Restarting", { status: 502 });
    };

    brain.end();
    brain.messages.push({
      id: "msg_recovered",
      type: "user",
      text: "Authoritative after restart",
      time: { created: 5 },
    });
    await expect
      .poll(() => app.state.messages.some((message) => message.id === "msg_recovered"), {
        timeout: 5000,
      })
      .toBe(true);
    await expect.poll(() => app.state.connection, { timeout: 5000 }).toBe("live");
    expect(
      brain.requests.filter((request) => request.url.endsWith("/api/event")).length,
    ).toBeGreaterThanOrEqual(4);
  } finally {
    await app.dispose();
  }
});

test("untrusted assistant markdown is sanitised before rendering and code is highlighted lazily", async () => {
  const brain = fixtureBrain();
  brain.messages.push({
    id: "msg_assistant",
    type: "assistant",
    agent: "build",
    model: { providerID: "test", id: "model" },
    time: { created: 2, completed: 3 },
    content: [
      {
        type: "text",
        text: '**Safe result**\n\n<img src="/leak" onerror="document.body.dataset.compromised=1"><svg onload="document.body.dataset.compromised=1"></svg><script>document.body.dataset.compromised=1</script>\n\n[Unsafe](javascript:alert(1))\n\n```js\nconst checked = true\n```',
      },
    ],
  });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.element(screen.getByText("Safe result", { exact: true })).toBeVisible();
    await expect
      .poll(() => document.querySelector(".markdown pre.shiki code")?.textContent)
      .toContain("const checked = true");
    expect(
      document.querySelector(
        ".markdown img, .markdown script, .markdown svg, .markdown [onerror], .markdown a[href^='javascript:']",
      ),
    ).toBeNull();
    expect(document.body.dataset.compromised).toBeUndefined();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("expired Sign-in closes live transport, clears private state and preserves the Session return link", async () => {
  const brain = fixtureBrain();

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.poll(() => app.state.connection).toBe("live");
    expect(await app.send("Keep working")).toBe(true);
    brain.server.intercept = () => new Response("Expired", { status: 401 });
    brain.end();
    await expect
      .element(screen.getByText("Signed out. Your agent Session has not been interrupted."))
      .toBeVisible();
    const signIn = screen.getByRole("link", { name: "Sign in", exact: true });
    const href = signIn.element().getAttribute("href")!;
    expect(new URL(href, "https://pwa.test").pathname).toBe("/auth/login");
    expect(new URL(href, "https://pwa.test").searchParams.get("returnTo")).toBe(
      `/?directory=%2Fprojects%2Fone&session=${sessionID}`,
    );
    expect(app.state.messages).toEqual([]);
    expect(brain.running).toBe(true);
    expect(brain.connections).toBe(0);
    const count = brain.requests.length;
    await app.visible(false);
    await app.visible(true);
    expect(brain.requests).toHaveLength(count);
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("a cold signed-out deep link keeps its intended Session before any snapshot exists", async () => {
  const brain = fixtureBrain();
  brain.server.intercept = () => new Response("Expired", { status: 401 });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.element(screen.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    expect(new URL(app.signInHref, "https://pwa.test").searchParams.get("returnTo")).toBe(
      `/?directory=%2Fprojects%2Fone&session=${sessionID}`,
    );
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("continuous incoming text cannot starve the initial authoritative transcript", async () => {
  const brain = fixtureBrain();

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  try {
    await app.open({ directory, sessionID });
    await expect.poll(() => app.state.connection).toBe("live");
    brain.messages.push({
      id: "msg_progress",
      type: "user",
      text: "Progress during a busy stream",
      time: { created: 5 },
    });
    brain.server.intercept = (request) => {
      if (request.url.includes("/message?"))
        brain.emit("session.text.delta", {
          sessionID,
          assistantMessageID: "msg_streaming",
          ordinal: 0,
          delta: ".",
        });
    };

    await app.refresh();
    await expect
      .poll(() => app.state.messages.some((message) => message.id === "msg_progress"))
      .toBe(true);
  } finally {
    brain.server.intercept = undefined;
    await app.dispose();
  }
});

test("User approves a permission and answers a question using the pinned V2 form API", async () => {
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

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Allow once" }).click();
    await expect.poll(() => brain.permissions.length).toBe(0);
    await screen.getByRole("combobox", { name: "Coverage" }).selectOptions("browser");
    await screen.getByRole("textbox", { name: "Notes" }).fill("Check visibility recovery too");
    await screen.getByRole("button", { name: "Send answer" }).click();
    await expect.poll(() => brain.forms.length).toBe(0);

    const permission = brain.requests.find((request) =>
      request.url.includes("/permission/per_one/reply"),
    )!;

    const answer = brain.requests.find((request) => request.url.includes("/form/frm_one/reply"))!;
    expect(await permission.json()).toEqual({ decision: "once", message: null });
    expect(await answer.json()).toEqual({
      answer: { scope: "browser", notes: "Check visibility recovery too" },
    });
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("live text patches without fetching; an event racing a snapshot forces reconciliation instead of duplicate text", async () => {
  const brain = fixtureBrain();
  brain.messages.push({
    id: "msg_answer",
    type: "assistant",
    agent: "build",
    model: { id: "model", providerID: "test" },
    time: { created: 2 },
    content: [{ type: "text", text: "Hello" }],
  });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  try {
    await app.open({ directory, sessionID });
    await expect.poll(() => app.state.connection).toBe("live");
    const before = brain.requests.length;
    brain.emit("session.text.delta", {
      sessionID,
      assistantMessageID: "msg_answer",
      ordinal: 0,
      delta: " world",
    });
    await expect
      .poll(() => app.state.messages.find((message) => message.id === "msg_answer"))
      .toMatchObject({ content: [{ text: "Hello world" }] });
    expect(brain.requests).toHaveLength(before);

    let release: (response: Response) => void = () => {};
    let held = false;

    const stale = new Promise<Response>((resolve) => {
      release = resolve;
    });

    brain.server.intercept = (request) => {
      if (!held && request.url.includes("/message?")) {
        held = true;

        return stale;
      }
    };

    await app.refresh();
    await expect.poll(() => held).toBe(true);
    brain.messages.splice(1, 1, {
      id: "msg_answer",
      type: "assistant",
      agent: "build",
      model: { id: "model", providerID: "test" },
      time: { created: 2 },
      content: [{ type: "text", text: "Hello authoritative" }],
    });
    brain.emit("session.text.delta", {
      sessionID,
      assistantMessageID: "msg_answer",
      ordinal: 0,
      delta: " authoritative",
    });
    release(
      Response.json({
        data: [
          {
            id: "msg_answer",
            type: "assistant",
            agent: "build",
            model: { id: "model", providerID: "test" },
            time: { created: 2 },
            content: [{ type: "text", text: "Hello stale" }],
          },
        ],
        cursor: {},
      }),
    );
    await expect
      .poll(() => app.state.messages.find((message) => message.id === "msg_answer"))
      .toMatchObject({ content: [{ text: "Hello authoritative" }] });
    brain.emit("session.text.delta", {
      sessionID: "ses_other",
      assistantMessageID: "msg_answer",
      ordinal: 0,
      delta: " not ours",
    });
    await app.visible(false);
    expect(app.state.messages.find((message) => message.id === "msg_answer")).toMatchObject({
      content: [{ text: "Hello authoritative" }],
    });
  } finally {
    await app.dispose();
  }
});

test("User creates a Project Session and selects its agent and model", async () => {
  const brain = fixtureBrain();
  const ref = Model.Ref.parse("test/model");
  brain.models.push(Schema.encodeSync(Model.Info)(Model.Info.default(ref.providerID, ref.id)));
  brain.agents.push(Schema.encodeSync(Agent.Info)(Agent.Info.default(Agent.ID.make("build"))));

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "New Session" }).click();
    await expect.poll(() => app.state.session?.id).toBe("ses_new");
    await screen.getByRole("combobox", { name: "Agent", exact: true }).selectOptions("build");
    await expect.poll(() => app.state.session?.agent).toBe("build");
    await screen.getByRole("button", { name: "Model", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search models", exact: true }).fill("test/model");
    await page.getByRole("button", { name: "model · test", exact: true }).click();
    await expect.poll(() => app.state.session?.model?.id).toBe("model");
    expect(
      brain.requests.some(
        (request) => request.method === "POST" && request.url.includes("ses_new/model"),
      ),
    ).toBe(true);
    expect(app.href).toBe("/?directory=%2Fprojects%2Fone&session=ses_new");
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("phone layout contains long transcripts, controls and approval cards without horizontal overflow", async () => {
  await page.viewport(390, 844);
  const brain = fixtureBrain();
  brain.messages.push({
    id: "msg_long",
    type: "assistant",
    agent: "build",
    model: { providerID: "test", id: "model" },
    time: { created: 2 },
    content: [
      {
        type: "text",
        text: `A result with a very long path: ${"/projects".repeat(100)}\n\n\`\`\`js\nconst long = "${"x".repeat(300)}"\n\`\`\``,
      },
    ],
  });
  brain.permissions.push({ id: "per_phone", sessionID, action: "bash", resources: ["pnpm test"] });

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await expect.element(screen.getByRole("button", { name: "Allow once" })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
  } finally {
    await screen.unmount();
    await app.dispose();
    await page.viewport(1280, 720);
  }
});

test("slow startup shows delayed waking feedback and an exact client/Brain version mismatch", async () => {
  const brain = fixtureBrain();
  let release: (response: Response) => void = () => {};

  const info = new Promise<Response>((resolve) => {
    release = resolve;
  });

  brain.server.intercept = (request) =>
    request.url.endsWith("/api/info") ? info.then((response) => response.clone()) : undefined;

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    expect(app.state.waking).toBe(false);
    await expect.element(screen.getByText("Waking Brain…", { exact: true })).toBeVisible();
    release(Response.json({ version: "99.0.0", pid: 1, urls: [], paths: { tmp: "/tmp" } }));
    await expect
      .element(
        screen.getByText(
          new RegExp(
            `Version mismatch: this app uses ${clientVersion.replaceAll(".", "\\.")}; the Brain uses 99\\.0\\.0`,
          ),
        ),
      )
      .toBeVisible();
    await expect.poll(() => app.state.waking).toBe(false);
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});
