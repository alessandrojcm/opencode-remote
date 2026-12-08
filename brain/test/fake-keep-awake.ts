import { Context, Effect, Layer, Ref, Schema } from "effect";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";

const IDLE_TIMEOUT_MS = 30_000;
const MAX_KEEP_AWAKE_MS = 3_600_000;

const Write = Schema.fromJsonString(
  Schema.Struct({
    duration_ms: Schema.optional(Schema.Number),
    until_ms: Schema.optional(Schema.Number),
  }),
);

export interface FakeKeepAwakeInterface {
  /** When the lease ends (epoch ms on the Effect clock), or null when none is live. */
  readonly until: Effect.Effect<number | null>;
  /** Every request, as `METHOD path host`. */
  readonly requests: Effect.Effect<readonly string[]>;
}

/** Reads what the in-memory Sprites 2 runtime socket holds. */
export class FakeKeepAwake extends Context.Service<FakeKeepAwake, FakeKeepAwakeInterface>()(
  "test/FakeKeepAwake",
) {}

/**
 * The Sprites 2 runtime socket's `/v1/self/keep-awake` in memory, on the Effect clock: one lease
 * per Sprite, last write wins, at most an hour, `DELETE` releases it. It also answers 404 to the
 * removed Tasks API, as the real socket does. Provides the `HttpClient` and `FakeKeepAwake`.
 */
export const fakeKeepAwakeLayer = Layer.effectContext(
  Effect.gen(function* () {
    const lease = yield* Ref.make<number | null>(null);
    const log = yield* Ref.make<readonly string[]>([]);
    const now = Effect.clockWith((clock) => clock.currentTimeMillis);

    const until = Effect.gen(function* () {
      const at = yield* now;

      return yield* Ref.updateAndGet(lease, (end) => (end !== null && end > at ? end : null));
    });

    const client = HttpClient.make((request, url) =>
      Effect.gen(function* () {
        yield* Ref.update(log, (lines) => [
          ...lines,
          `${request.method} ${url.pathname} ${url.host}`,
        ]);

        const respond = (
          status: number,
          body?: Readonly<Record<string, number | boolean | string | null>>,
        ) =>
          HttpClientResponse.fromWeb(
            request,
            new Response(body === undefined ? null : JSON.stringify(body), {
              status,
              headers: { "content-type": "application/json" },
            }),
          );

        if (url.host !== "sprite" || url.pathname !== "/v1/self/keep-awake")
          return respond(404, { error: "not found" });

        if (request.method === "GET")
          return respond(200, {
            auto_idle: true,
            idle_timeout_ms: IDLE_TIMEOUT_MS,
            keep_awake_until_ms: yield* until,
            max_keep_awake_ms: MAX_KEEP_AWAKE_MS,
          });

        if (request.method === "DELETE") {
          yield* Ref.set(lease, null);

          return respond(200, { keep_awake_until_ms: null });
        }

        if (request.method !== "POST" || !(request.body instanceof HttpBody.Uint8Array))
          return respond(400, { error: "bad request" });

        const body = yield* Schema.decodeUnknownEffect(Write)(
          new TextDecoder().decode(request.body.body),
        ).pipe(Effect.orElseSucceed(() => ({ duration_ms: undefined, until_ms: undefined })));

        const at = yield* now;

        const end = body.duration_ms === undefined ? body.until_ms : at + body.duration_ms;

        if (end === undefined || end <= at || end - at > MAX_KEEP_AWAKE_MS)
          return respond(400, { error: "invalid keep-awake" });

        yield* Ref.set(lease, end);

        return respond(200, { keep_awake_until_ms: end });
      }),
    );

    return Context.make(HttpClient.HttpClient, client).pipe(
      Context.add(FakeKeepAwake, FakeKeepAwake.of({ until, requests: Ref.get(log) })),
    );
  }),
);
