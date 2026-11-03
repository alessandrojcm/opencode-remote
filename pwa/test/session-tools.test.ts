import { expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-svelte";
import SessionWorkspace from "../src/lib/components/SessionWorkspace.svelte";
import SandboxTerminal from "../src/lib/components/SandboxTerminal.svelte";
import { createSessionController } from "../src/lib/session/controller.svelte.js";
import type { TerminalRenderer } from "../src/lib/session/terminal-renderer.js";
import { SignInIdentity } from "../src/lib/session/identity.js";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";

test("files, changes and file attachments use the selected Working copy", async () => {
  const brain = fixtureBrain();
  let prompt: unknown;
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/fs/list"))
      return Response.json({
        location: { directory },
        data:
          url.searchParams.get("path") === "src"
            ? [{ path: "src/main.ts", type: "file" }]
            : [
                { path: "src/", type: "directory" },
                { path: "README.md", type: "file" },
              ],
      });

    if (url.pathname.endsWith("/fs/read/README.md")) return new Response("Hello from Sandbox");

    if (url.pathname.endsWith("/fs/find"))
      return Response.json({
        location: { directory },
        data: [{ path: "README.md", type: "file" }],
      });

    if (url.pathname.endsWith("/vcs/diff"))
      return Response.json({
        location: { directory },
        data: [
          { file: "README.md", patch: "+hello", additions: 1, deletions: 0, status: "modified" },
        ],
      });

    if (url.pathname.endsWith("/prompt")) {
      void request
        .clone()
        .json()
        .then((body) => {
          prompt = body;
        });
    }
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Files & changes", exact: true }).click();
    await page.getByRole("button", { name: "src/", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "src/main.ts" })).toBeVisible();
    await page.getByRole("button", { name: "Up" }).click();
    await page.getByRole("button", { name: "README.md", exact: true }).click();
    await expect.element(page.getByText("Hello from Sandbox")).toBeVisible();
    await page.getByRole("tab", { name: "Changes", exact: true }).click();
    await expect.element(page.getByText("README.md · modified · +1 −0")).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await screen.getByRole("button", { name: "Add context" }).click();
    await page.getByRole("menuitem", { name: "@file", exact: true }).click();
    await screen.getByRole("button", { name: "@README.md" }).click();
    await screen.getByRole("textbox", { name: "Message" }).fill("Review this file");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => prompt)
      .toMatchObject({
        text: "Review this file",
        files: [{ uri: "file:///projects/one/README.md", name: "README.md" }],
      });

    for (const request of brain.requests.filter((request) => /\/api\/(fs|vcs)\//.test(request.url)))
      expect(new URL(request.url).searchParams.get("location[directory]")).toBe(directory);
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("Sandbox terminal reconnects after a socket closes and is removed on close", async () => {
  await page.viewport(390, 844);
  const brain = fixtureBrain();

  const info = {
    id: "pty_one",
    title: "Sandbox",
    command: "/bin/sh",
    args: [],
    cwd: directory,
    status: "running",
    pid: 1,
  };

  let removed = false;
  let tokens = 0;
  let createBody: unknown;
  const sockets: FakeSocket[] = [];
  const input: string[] = [];
  const sizes: unknown[] = [];

  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    binaryType = "";
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
    constructor(readonly url: string) {
      sockets.push(this);
      setTimeout(() => {
        this.onopen?.();
      }, 0);
    }
    send(data: string) {
      input.push(data);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  vi.stubGlobal("WebSocket", FakeSocket);
  brain.server.intercept = (request) => {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/fs/list"))
      return Response.json({ location: { directory }, data: [] });

    if (url.pathname.endsWith("/pty") && request.method === "POST") {
      void request
        .clone()
        .json()
        .then((value) => {
          createBody = value;
        });

      return Response.json({ location: { directory }, data: info });
    }

    if (url.pathname.endsWith("/connect-token")) {
      tokens++;

      return Response.json({
        location: { directory },
        data: { ticket: `ticket${tokens}`, expires_in: 60 },
      });
    }

    if (url.pathname.endsWith("/pty/pty_one") && request.method === "PUT") {
      void request
        .clone()
        .json()
        .then((value) => {
          sizes.push(value);
        });

      return Response.json({ location: { directory }, data: info });
    }

    if (url.pathname.endsWith("/pty/pty_one") && request.method === "DELETE") {
      removed = true;

      return new Response(null, { status: 204 });
    }
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Terminal", exact: true }).click();
    await screen.getByRole("button", { name: "Open Sandbox terminal" }).click();
    await expect.element(screen.getByText("Sandbox terminal connected")).toBeVisible();
    expect(
      document.querySelector(".terminal-host")!.getBoundingClientRect().height,
    ).toBeGreaterThan(200);
    await expect
      .element(screen.getByRole("textbox", { name: "Terminal input and output" }))
      .toBeVisible();
    await expect
      .poll(() => createBody)
      .toMatchObject({ cwd: directory, title: expect.stringMatching(/^Remote PWA /) });
    await expect.poll(() => sizes.length).toBeGreaterThan(0);
    expect(sizes[0]).toMatchObject({
      size: { rows: expect.any(Number), cols: expect.any(Number) },
    });
    await userEvent.keyboard("pwd{Enter}");
    await expect.poll(() => input.join("")).toContain("pwd\r");
    sockets[0]!.onmessage?.({ data: "hello" });
    await screen.getByRole("searchbox", { name: "Find" }).fill("hello");
    await expect.element(screen.getByText("1 matches", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Next match" }).click();
    const url = new URL(sockets[0]!.url);
    expect(url.searchParams.get("location[directory]")).toBe(directory);
    expect(url.pathname).toBe("/api/oc/api/pty/pty_one/connect");
    sockets[0]!.close();
    await screen.getByRole("button", { name: "Reconnect" }).click();
    await expect.poll(() => sockets.length).toBe(2);
    expect(input.join("")).toBe("pwd\r");
    expect(new URL(sockets[1]!.url).searchParams.get("cursor")).toBe("5");
    await screen.getByRole("button", { name: "Close terminal" }).click();
    await expect.poll(() => removed).toBe(true);
  } finally {
    await screen.unmount();
    await app.dispose();
    vi.unstubAllGlobals();
    await page.viewport(1280, 720);
  }
});

test("revert failure and missing Session snapshots are shown rather than claimed successful", async () => {
  const brain = fixtureBrain();
  let body: unknown;
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

    if (path.endsWith("/diff")) return new Response("Snapshot unavailable", { status: 404 });

    if (path.endsWith("/revert/stage")) {
      void request
        .clone()
        .json()
        .then((value) => {
          body = value;
        });

      return new Response("Snapshot unavailable", { status: 500 });
    }
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Files & changes", exact: true }).click();
    await page.getByRole("tab", { name: "Session changes" }).click();
    await expect
      .element(page.getByText(/Older snapshots may be unavailable after a Reset/))
      .toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await screen.getByRole("button", { name: "Revert to here" }).click();
    await screen.getByRole("button", { name: "Confirm revert" }).click();
    await expect.element(screen.getByText(/Could not revert this step/)).toBeVisible();
    await expect.poll(() => body).toEqual({ messageID: "msg_first" });
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("successful revert refreshes the Session and hides messages at the rewind boundary", async () => {
  const brain = fixtureBrain();
  let reverted = false;
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

    if (path.endsWith("/revert/stage")) {
      reverted = true;

      return Response.json({ location: { directory }, data: { messageID: "msg_first" } });
    }

    if (path.endsWith(`/session/${sessionID}`) && reverted)
      return Response.json({
        location: { directory },
        data: { ...brain.session(), revert: { messageID: "msg_first" } },
      });
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Revert to here" }).click();
    await screen.getByRole("button", { name: "Confirm revert" }).click();
    await expect.element(screen.getByText(/Later messages are hidden/)).toBeVisible();
    await expect.element(screen.getByText(/No file restoration was demonstrated/)).toBeVisible();
    await expect
      .element(screen.getByText("Review the routing boundary", { exact: true }))
      .not.toBeInTheDocument();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test.each(["undo", "send"] as const)(
  "staged revert reports file changes and confirms %s",
  async (action) => {
    const brain = fixtureBrain();
    let reverted = false;
    let sent = false;
    brain.server.intercept = (request) => {
      const path = new URL(request.url).pathname;

      if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

      if (path.endsWith("/revert/stage")) {
        reverted = true;

        return Response.json({
          data: {
            messageID: "msg_first",
            files: [{ file: "a.txt", patch: "+x", additions: 1, deletions: 0, status: "modified" }],
          },
        });
      }

      if (path.endsWith("/revert") && request.method === "DELETE") {
        reverted = false;

        return new Response(null, { status: 204 });
      }

      if (path.endsWith("/prompt")) {
        sent = true;
        reverted = false;
        brain.messages.splice(0);
      }

      if (path.endsWith(`/session/${sessionID}`))
        return Response.json({
          location: { directory },
          data: reverted
            ? { ...brain.session(), revert: { messageID: "msg_first" } }
            : brain.session(),
        });
    };

    const app = createSessionController(
      "https://pwa.test",
      SignInIdentity.layerTest("fixture"),
      brain.layer,
    );

    const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

    try {
      await screen.getByRole("button", { name: "Revert to here" }).click();
      await expect.element(screen.getByText(/permanently removes them/)).toBeVisible();
      await screen.getByRole("button", { name: "Confirm revert" }).click();
      await expect.element(screen.getByText(/reported 1 file changes/)).toBeVisible();

      if (action === "undo") {
        await screen.getByRole("button", { name: "Undo staged revert" }).click();
        await expect
          .element(screen.getByText("Review the routing boundary", { exact: true }))
          .toBeVisible();
        expect(reverted).toBe(false);
      } else {
        await screen.getByRole("textbox", { name: "Message" }).fill("Continue");
        await screen.getByRole("button", { name: "Send", exact: true }).click();
        expect(sent).toBe(false);
        await expect
          .element(screen.getByText(/Confirm sending and permanently removing/))
          .toBeVisible();
        await screen.getByRole("button", { name: "Confirm send" }).click();
        await expect.poll(() => sent).toBe(true);
        expect(reverted).toBe(false);
        expect(brain.messages.some((message) => message.id === "msg_first")).toBe(false);
      }
    } finally {
      await screen.unmount();
      await app.dispose();
    }
  },
);

test.each(["different", "same"] as const)(
  "send confirmation is invalidated after undo and restaging the %s boundary",
  async (boundary) => {
    const brain = fixtureBrain();
    brain.messages.push({
      id: "msg_second",
      type: "user",
      text: "Second message",
      time: { created: 2 },
    });
    let staged = "";
    let prompts = 0;
    brain.server.intercept = (request) => {
      const path = new URL(request.url).pathname;

      if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

      if (path.endsWith("/revert/stage"))
        return request
          .clone()
          .json()
          .then((body) => {
            staged = body.messageID;

            return Response.json({ data: { messageID: staged } });
          });

      if (path.endsWith("/revert") && request.method === "DELETE") {
        staged = "";

        return new Response(null, { status: 204 });
      }

      if (path.endsWith("/prompt")) prompts++;

      if (path.endsWith(`/session/${sessionID}`))
        return Response.json({
          location: { directory },
          data: staged ? { ...brain.session(), revert: { messageID: staged } } : brain.session(),
        });
    };

    const app = createSessionController(
      "https://pwa.test",
      SignInIdentity.layerTest("fixture"),
      brain.layer,
    );

    const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

    try {
      await screen.getByRole("button", { name: "Revert to here" }).nth(1).click();
      await screen.getByRole("button", { name: "Confirm revert" }).click();
      await expect
        .element(screen.getByRole("button", { name: "Undo staged revert" }))
        .toBeVisible();
      await screen.getByRole("textbox", { name: "Message" }).fill("Keep my draft");
      await screen.getByRole("button", { name: "Send", exact: true }).click();
      await expect.element(screen.getByRole("button", { name: "Confirm send" })).toBeVisible();
      await screen.getByRole("button", { name: "Undo staged revert" }).click();
      await expect.element(screen.getByText("Second message", { exact: true })).toBeVisible();
      await screen
        .getByRole("button", { name: "Revert to here" })
        .nth(boundary === "same" ? 1 : 0)
        .click();
      await screen.getByRole("button", { name: "Confirm revert" }).click();
      await expect
        .element(screen.getByRole("button", { name: "Undo staged revert" }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("textbox", { name: "Message" }))
        .toHaveValue("Keep my draft");
      await screen.getByRole("button", { name: "Send", exact: true }).click();
      expect(prompts).toBe(0);
      await expect.element(screen.getByRole("button", { name: "Confirm send" })).toBeVisible();
      await screen.getByRole("button", { name: "Confirm send" }).click();
      await expect.poll(() => prompts).toBe(1);
    } finally {
      await screen.unmount();
      await app.dispose();
    }
  },
);

test("a failed confirmed send requires a new confirmation and preserves the draft", async () => {
  const brain = fixtureBrain();
  let staged = false;
  let prompts = 0;
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

    if (path.endsWith("/revert/stage")) {
      staged = true;

      return Response.json({ data: { messageID: "msg_first" } });
    }

    if (path.endsWith(`/session/${sessionID}`))
      return Response.json({
        location: { directory },
        data: staged ? { ...brain.session(), revert: { messageID: "msg_first" } } : brain.session(),
      });

    if (path.endsWith("/prompt")) {
      prompts++;

      return new Response("unavailable", { status: 503 });
    }
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Revert to here" }).click();
    await screen.getByRole("button", { name: "Confirm revert" }).click();
    await expect.element(screen.getByRole("button", { name: "Undo staged revert" })).toBeVisible();
    await screen.getByRole("textbox", { name: "Message" }).fill("Preserve this draft");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await screen.getByRole("button", { name: "Confirm send" }).click();
    await expect.poll(() => prompts).toBe(1);
    await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect
      .element(screen.getByRole("textbox", { name: "Message" }))
      .toHaveValue("Preserve this draft");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    expect(prompts).toBe(1);
    await expect.element(screen.getByRole("button", { name: "Confirm send" })).toBeVisible();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("a retained PWA terminal can be found and explicitly closed after reopening", async () => {
  const brain = fixtureBrain();
  let exists = false;
  let removed = false;

  const pty = {
    id: "pty_retained",
    title: "Sandbox",
    command: "/bin/sh",
    args: [],
    cwd: directory,
    status: "running",
    pid: 1,
  };

  class Socket {
    static OPEN = 1;
    readyState = 1;
    binaryType = "";
    onopen = null;
    onclose = null;
    onerror = null;
    onmessage = null;
    send() {}
    close() {}
  }

  vi.stubGlobal("WebSocket", Socket);
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

    if (path.endsWith("/pty") && request.method === "GET")
      return Response.json({
        location: { directory },
        data: [...(exists ? [pty] : []), { ...pty, id: "pty_agent", title: "Agent" }],
      });

    if (path.endsWith("/pty") && request.method === "POST") {
      exists = true;

      return Response.json({ location: { directory }, data: pty });
    }

    if (path.endsWith("/connect-token"))
      return Response.json({
        location: { directory },
        data: { ticket: "fixture", expires_in: 60 },
      });

    if (path.endsWith("/pty/pty_retained") && request.method === "DELETE") {
      removed = true;
      exists = false;

      return new Response(null, { status: 204 });
    }
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Terminal", exact: true }).click();
    await screen.getByRole("button", { name: "Open Sandbox terminal" }).click();
    await expect.poll(() => exists).toBe(true);
    await screen.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect.element(screen.getByText(/pty_retained/)).toBeVisible();
    expect(removed).toBe(false);
    await expect.element(screen.getByText(/pty_agent/)).not.toBeInTheDocument();
    await screen.unmount();
    await app.dispose();

    const reopenedApp = createSessionController(
      "https://pwa.test",
      SignInIdentity.layerTest("fixture"),
      brain.layer,
    );

    const reopened = await render(SessionWorkspace, {
      app: reopenedApp,
      destination: { directory, sessionID },
    });

    try {
      await reopened.getByRole("button", { name: "Terminal", exact: true }).click();
      await expect.element(reopened.getByText(/pty_retained/)).toBeVisible();
      await reopened.getByRole("button", { name: "Close saved terminal" }).click();
      await expect.poll(() => removed).toBe(true);
    } finally {
      await reopened.unmount();
      await reopenedApp.dispose();
    }
  } finally {
    await app.dispose();
    vi.unstubAllGlobals();
  }
});

test.each(["create", "token", "remove"] as const)(
  "terminal %s failure stays visible",
  async (failure) => {
    const brain = fixtureBrain();

    const info = {
      id: "pty_one",
      title: "Sandbox",
      command: "/bin/sh",
      args: [],
      cwd: directory,
      status: "running",
      pid: 1,
    };

    brain.server.intercept = (request) => {
      const path = new URL(request.url).pathname;

      if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

      if (path.endsWith("/pty") && request.method === "POST")
        return failure === "create"
          ? new Response("Unavailable", { status: 500 })
          : Response.json({ location: { directory }, data: info });

      if (path.endsWith("/connect-token")) return new Response("Unavailable", { status: 500 });

      if (path.endsWith("/pty/pty_one") && request.method === "DELETE")
        return failure === "remove"
          ? new Response("Unavailable", { status: 500 })
          : new Response(null, { status: 204 });
    };

    const app = createSessionController(
      "https://pwa.test",
      SignInIdentity.layerTest("fixture"),
      brain.layer,
    );

    const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

    try {
      await screen.getByRole("button", { name: "Terminal", exact: true }).click();
      await screen.getByRole("button", { name: "Open Sandbox terminal" }).click();

      if (failure === "create")
        await expect
          .element(screen.getByText("Could not open the Sandbox terminal."))
          .toBeVisible();
      else
        await expect
          .element(screen.getByText("Could not connect to the Sandbox terminal."))
          .toBeVisible();

      if (failure === "remove") {
        await screen.getByRole("button", { name: "Close terminal" }).click();
        await expect
          .element(screen.getByText("Could not remove the Sandbox terminal. Try closing it again."))
          .toBeVisible();
      }
    } finally {
      await screen.unmount();
      await app.dispose();
    }
  },
);

test("closing during Pty creation removes the eventual Pty", async () => {
  const brain = fixtureBrain();
  let release: (response: Response) => void = () => {};
  let requested = false;
  let removed = false;
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/fs/list")) return Response.json({ location: { directory }, data: [] });

    if (path.endsWith("/pty") && request.method === "POST") {
      requested = true;

      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    }

    if (path.endsWith("/pty/pty_one") && request.method === "DELETE") {
      removed = true;

      return new Response(null, { status: 204 });
    }
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SessionWorkspace, { app, destination: { directory, sessionID } });

  try {
    await screen.getByRole("button", { name: "Terminal", exact: true }).click();
    await screen.getByRole("button", { name: "Open Sandbox terminal" }).click();
    await expect.poll(() => requested).toBe(true);
    await screen.getByRole("button", { name: "Close terminal" }).click();
    release(
      Response.json({
        location: { directory },
        data: {
          id: "pty_one",
          title: "Sandbox",
          command: "/bin/sh",
          args: [],
          cwd: directory,
          status: "running",
          pid: 1,
        },
      }),
    );
    await expect.poll(() => removed).toBe(true);
    await expect
      .element(screen.getByRole("button", { name: "Open Sandbox terminal" }))
      .toBeVisible();
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("terminal initialization failure is visible and does not create a Pty", async () => {
  const brain = fixtureBrain();

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SandboxTerminal, {
    app,
    directory,
    close: () => {},
    rendererLoader: () => Promise.reject(new Error("init failed")),
  });

  try {
    await expect
      .element(screen.getByText("Could not initialize the terminal display."))
      .toBeVisible();
    expect(brain.requests.some((request) => new URL(request.url).pathname.endsWith("/pty"))).toBe(
      false,
    );
  } finally {
    await screen.unmount();
    await app.dispose();
  }
});

test("a renderer that finishes loading after unmount is destroyed without opening a Pty", async () => {
  const brain = fixtureBrain();
  let finishRenderer: (renderer: TerminalRenderer) => void = () => {};
  let makeRenderer: (() => Promise<TerminalRenderer>) | undefined;
  const destroyed = vi.fn();

  const renderer = {
    rows: 24,
    cols: 80,
    write: vi.fn(),
    focus: vi.fn(),
    search: vi.fn(),
    findNext: () => false,
    findPrevious: () => false,
    clearSearch: vi.fn(),
    destroy: destroyed,
  };

  const app = createSessionController(
    "https://pwa.test",
    SignInIdentity.layerTest("fixture"),
    brain.layer,
  );

  const screen = await render(SandboxTerminal, {
    app,
    directory,
    close: () => {},
    rendererLoader: async () => ({
      createTerminalRenderer: async () => {
        makeRenderer = () =>
          new Promise<TerminalRenderer>((resolve) => {
            finishRenderer = resolve;
          });

        return makeRenderer();
      },
    }),
  });

  try {
    await expect.poll(() => makeRenderer).toBeTypeOf("function");
    await screen.unmount();
    finishRenderer(renderer);
    await expect.poll(() => destroyed).toHaveBeenCalledOnce();
    expect(brain.requests.some((request) => new URL(request.url).pathname.endsWith("/pty"))).toBe(
      false,
    );
  } finally {
    await app.dispose();
  }
});
