import { Effect, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { expect, test } from "vite-plus/test";
import { LiveSession } from "../src/lib/session/live.js";
import { OpenCodeTransport } from "../src/lib/session/opencode.js";
import { directory, fixtureBrain, sessionID } from "./fixtures/brain.js";

test("SSE reconnection backoff grows to ten seconds and never exceeds the cap", async () => {
  const brain = fixtureBrain();
  let attempts = 0;
  brain.server.intercept = (request) => {
    if (!request.url.endsWith("/api/event")) return;
    attempts++;

    return new Response("Unavailable", { status: 503 });
  };

  const runtime = ManagedRuntime.make(
    LiveSession.layer.pipe(
      Layer.provide(OpenCodeTransport.layer("https://pwa.test/api/oc", "fixture")),
      Layer.provide(brain.layer),
      Layer.provideMerge(TestClock.layer()),
    ),
  );

  try {
    await runtime.runPromise(
      Effect.flatMap(LiveSession, (live) => live.open({ directory, sessionID })),
    );
    await expect.poll(() => attempts).toBe(1);

    for (const [index, delay] of [250, 500, 1000, 2000, 4000, 8000, 10000, 10000].entries()) {
      await runtime.runPromise(TestClock.adjust(delay - 1));
      expect(attempts).toBe(index + 1);
      await runtime.runPromise(TestClock.adjust(1));
      await expect.poll(() => attempts).toBe(index + 2);
    }

    await runtime.runPromise(Effect.flatMap(LiveSession, (live) => live.visible(false)));
    await runtime.runPromise(TestClock.adjust(60000));
    expect(attempts).toBe(9);
  } finally {
    await runtime.dispose();
  }
});
