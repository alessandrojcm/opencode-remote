import { Effect, Layer } from "effect";
import { expect, test, vi } from "vite-plus/test";
import { TerminalSessions } from "../src/lib/session/terminal.js";
import { OpenCodeTransport } from "../src/lib/session/opencode.js";
import { directory, fixtureBrain } from "./fixtures/brain.js";

test.each(["production", "test"] as const)(
  "terminal session %s Layer creates, resizes and removes",
  async (implementation) => {
    const brain = fixtureBrain();
    let removed = false;
    let resized = false;

    const pty = {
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

      if (path.endsWith("/pty") && request.method === "POST")
        return Response.json({ location: { directory }, data: pty });

      if (path.endsWith("/connect-token"))
        return Response.json({
          location: { directory },
          data: { ticket: "fixture", expires_in: 60 },
        });

      if (path.endsWith("/pty/pty_one") && request.method === "PUT") {
        resized = true;

        return Response.json({ location: { directory }, data: pty });
      }

      if (path.endsWith("/pty/pty_one") && request.method === "DELETE") {
        removed = true;

        return new Response(null, { status: 204 });
      }
    };

    class Socket {
      static OPEN = 1;
      readyState = 1;
      binaryType = "";
      onopen = null;
      onclose = null;
      onerror = null;
      onmessage = null;
      close() {}
      send(_text: string) {}
    }

    vi.stubGlobal("WebSocket", Socket);

    const live = TerminalSessions.layer("https://pwa.test").pipe(
      Layer.provide(OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture")),
      Layer.provide(brain.layer),
    );

    const fake = TerminalSessions.layerTest(() =>
      Effect.succeed({
        connect: Effect.void,
        disconnect: Effect.void,
        resize: () =>
          Effect.sync(() => {
            resized = true;
          }),
        send: () => Effect.void,
        close: Effect.sync(() => {
          removed = true;
        }),
      }),
    );

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const service = yield* TerminalSessions;
          const handle = yield* service.open(directory, () => {});
          yield* handle.connect;
          yield* handle.resize(24, 80);
          yield* handle.send("pwd\r");
          yield* handle.close;
        }).pipe(Effect.provide(implementation === "production" ? live : fake)),
      );
      expect(resized).toBe(true);
      expect(removed).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test("a Pty whose create response was lost is recoverable by its browser ownership title", async () => {
  const brain = fixtureBrain();
  const owner = crypto.randomUUID();
  localStorage.setItem("remote-opencode.terminal-owner", owner);
  let removed = false;
  brain.server.intercept = (request) => {
    const path = new URL(request.url).pathname;

    if (path.endsWith("/pty") && request.method === "GET")
      return Response.json({
        location: { directory },
        data: [
          {
            id: "pty_lost",
            title: `Remote PWA ${owner} ${crypto.randomUUID()}`,
            command: "/bin/sh",
            args: [],
            cwd: directory,
            status: "running",
            pid: 1,
          },
          {
            id: "pty_agent",
            title: "Agent",
            command: "/bin/sh",
            args: [],
            cwd: directory,
            status: "running",
            pid: 2,
          },
        ],
      });

    if (path.endsWith("/pty/pty_lost") && request.method === "DELETE") {
      removed = true;

      return new Response(null, { status: 204 });
    }
  };

  const layer = TerminalSessions.layer("https://pwa.test").pipe(
    Layer.provide(OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture")),
    Layer.provide(brain.layer),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* TerminalSessions;
      const ptys = yield* service.list(directory);
      expect(ptys.map((pty) => pty.id)).toEqual(["pty_lost"]);
      yield* service.remove(directory, ptys[0]!.id);
    }).pipe(Effect.provide(layer)),
  );
  expect(removed).toBe(true);
});
