import { Effect, Layer, Result, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect, test } from "vite-plus/test";
import { OpenCodeTransport } from "../src/lib/session/opencode.js";
import { Session } from "@opencode/client/effect";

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
