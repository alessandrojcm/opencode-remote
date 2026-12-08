import { Effect, Layer, Result, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect, test } from "vite-plus/test";
import { OpenCodeTransport } from "../src/lib/session/opencode.js";
import { Session, Skill } from "@opencode/client/effect";

test("the pinned client reads Project Sessions with gateway scope and Sign-in headers", async () => {
  const requests: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);

    return Response.json({ data: [], cursor: {} });
  };

  const layer = OpenCodeTransport.layer("https://pwa.test/api/oc", "sign-in-fixture").pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const transport = yield* OpenCodeTransport;
      expect(yield* transport.sessions("/projects/one")).toEqual({ data: [], cursor: {} });
    }).pipe(Effect.provide(layer)),
  );

  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  expect(new URL(request.url).pathname).toBe("/api/oc/api/session");
  expect(new URL(request.url).searchParams.get("location[directory]")).toBe("/projects/one");
  expect(request.headers.get("x-sign-in-id")).toBe("sign-in-fixture");
  expect(request.headers.get("x-requested-with")).toBe("XMLHttpRequest");
  expect(request.cache).toBe("no-store");
  expect(request.redirect).toBe("manual");
});

test("Session creation sends only the selected Location, never the pinned client's null id or parentID", async () => {
  const requests: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);

    return Response.json({
      location: { directory: "/projects/one" },
      data: {
        id: "ses_new",
        projectID: "project_one",
        location: { directory: "/projects/one" },
        time: { created: 1, updated: 1 },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    });
  };

  const layer = OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture").pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const transport = yield* OpenCodeTransport;
      const created = yield* transport.create("/projects/one");
      expect(created.id).toBe("ses_new");
      expect(created.location.directory).toBe("/projects/one");
    }).pipe(Effect.provide(layer)),
  );

  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  expect(request.method).toBe("POST");
  expect(new URL(request.url).pathname).toBe("/api/oc/api/session");
  expect(new URL(request.url).searchParams.get("location[directory]")).toBe("/projects/one");
  expect(request.headers.get("x-sign-in-id")).toBe("fixture");
  expect(request.headers.get("x-requested-with")).toBe("XMLHttpRequest");
  expect(await request.json()).toStrictEqual({ location: { directory: "/projects/one" } });
});

test.each([401, 403, 502, 503])(
  "HTTP %s survives the SDK's error decoding for reads and SSE",
  async (status) => {
    const fetch: typeof globalThis.fetch = async () =>
      new Response("Request unavailable", { status });

    const layer = OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture").pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const transport = yield* OpenCodeTransport;
        const read = yield* Effect.result(transport.sessions("/projects/one"));
        const events = yield* Effect.result(Stream.runDrain(transport.events));

        expect(Result.isFailure(read) && read.failure.status).toBe(status);
        expect(Result.isFailure(events) && events.failure.status).toBe(status);
      }).pipe(Effect.provide(layer)),
    );
  },
);

test("message pagination lets the opaque cursor carry order after the first page", async () => {
  const requests: URL[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(new Request(input, init).url);
    requests.push(url);

    if (url.searchParams.has("cursor") && url.searchParams.has("order"))
      return new Response("Cursor and order are mutually exclusive", { status: 400 });

    return url.searchParams.has("cursor")
      ? Response.json({ data: [], cursor: { previous: null, next: null } })
      : Response.json({
          data: [{ id: "msg_one", type: "user", text: "A real transcript", time: { created: 1 } }],
          cursor: { previous: null, next: "page_two" },
        });
  };

  const layer = OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture").pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const transport = yield* OpenCodeTransport;
      const messages = yield* transport.messages("/projects/one", Session.ID.make("ses_one"));
      expect(messages).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
  );
  expect(requests[0]!.searchParams.get("order")).toBe("asc");
  expect(requests[1]!.searchParams.has("order")).toBe(false);
});

test("chat commands, skills, compact and shell use the pinned scoped API, not literal prompts", async () => {
  const requests: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    const path = new URL(request.url).pathname;

    if (request.method === "GET")
      return Response.json({ location: { directory: "/projects/one" }, data: [] });

    if (path.endsWith("/compact"))
      return Response.json({
        location: { directory: "/projects/one" },
        data: {
          id: "msg_compact",
          sessionID: "ses_one",
          type: "compaction",
          payload: {},
          delivery: "steer",
          time: { created: 3 },
        },
      });

    return new Response(null, { status: 204 });
  };

  const layer = OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture").pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* OpenCodeTransport;
      expect(yield* api.catalog("/projects/one")).toEqual({
        models: [],
        agents: [],
        commands: [],
        skills: [],
      });
      yield* api.runCommand(
        "/projects/one",
        Session.ID.make("ses_one"),
        "review",
        "Check the boundary",
        ["src/a b.ts"],
        {
          skills: [{ id: Skill.ID.make("security-audit") }],
          agents: [{ name: "build" }],
          files: [{ uri: "data:text/plain;base64,aGVsbG8=", name: "notes.txt" }],
        },
      );
      yield* api.compact("/projects/one", Session.ID.make("ses_one"));
      yield* api.shell("/projects/one", Session.ID.make("ses_one"), "pnpm test");
    }).pipe(Effect.provide(layer)),
  );
  expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
    "/api/oc/api/model",
    "/api/oc/api/agent",
    "/api/oc/api/command",
    "/api/oc/api/skill",
    "/api/oc/api/session/ses_one/command",
    "/api/oc/api/session/ses_one/compact",
    "/api/oc/api/session/ses_one/shell",
  ]);

  for (const request of requests) {
    expect(new URL(request.url).searchParams.get("location[directory]")).toBe("/projects/one");
    expect(request.headers.get("x-sign-in-id")).toBe("fixture");
    expect(request.headers.get("x-requested-with")).toBe("XMLHttpRequest");
  }

  expect(await requests[4]!.json()).toMatchObject({
    name: "review",
    text: "Check the boundary",
    skills: [{ id: "security-audit" }],
    agents: [{ name: "build" }],
    files: [
      { uri: "file:///projects/one/src/a%20b.ts", name: "src/a b.ts" },
      { name: "notes.txt" },
    ],
  });
});
