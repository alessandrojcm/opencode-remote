import { NodeHttpClient } from "@effect/platform-node";
import { Context, Duration, Effect, Layer, Ref, Schema, Semaphore } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

/** The Sprite runtime's management socket: the Tasks API (Sprites 1) or the keep-awake lease (Sprites 2). */
export const SPRITE_API_SOCKET = "/.sprite/api.sock";

/** A Sprite-side hold lasts at most an hour; the runtime refuses longer ones. */
export const MAX_SPRITE_HOLD = Duration.hours(1);

/**
 * Which runtime API backs the holds: `tasks`, one Sprite Task per name (Sprites 1), or
 * `keep-awake`, the Sprite's single keep-awake lease (Sprites 2, which has no Tasks API).
 */
export const SpriteHoldsMode = Schema.Literals(["tasks", "keep-awake"]);

export type SpriteHoldsMode = typeof SpriteHoldsMode.Type;

/** Hold names: lowercase letters, numbers and dashes (the Tasks API's alphabet, kept for every backend). */
export const isSpriteHoldName = (name: string) => /^[a-z0-9-]+$/.test(name);

export interface SpriteHold {
  readonly name: string;
  readonly expiresAt: string;
}

/** A runtime hold call failed: the socket did not answer, or answered with an error. */
export class SpriteHoldError extends Schema.TaggedError<SpriteHoldError>()("SpriteHoldError", {
  operation: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `Sprite hold ${this.operation} failed: ${this.detail}`;
  }
}

/**
 * The Sprite's own pause holds. While at least one named hold is live the Sprite keeps running; a
 * hold frees the Sprite when it is released or expires.
 */
export interface SpriteHoldsInterface {
  /** Takes or refreshes the named hold, expiring `expire` from now (at most an hour). */
  readonly hold: (name: string, expire: Duration.Input) => Effect.Effect<void, SpriteHoldError>;
  /** Releases the named hold; one that is already gone is not an error. */
  readonly release: (name: string) => Effect.Effect<void, SpriteHoldError>;
  /** Every live named hold. */
  readonly list: Effect.Effect<readonly SpriteHold[], SpriteHoldError>;
}

const TaskList = Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ name: Schema.String, expires_at: Schema.String })),
});

/** Milliseconds, capped at the runtime's maximum. */
function capped(expire: Duration.Input) {
  return Duration.toMillis(Duration.min(Duration.fromInputUnsafe(expire), MAX_SPRITE_HOLD));
}

/** Whole seconds, at least one and at most the runtime's maximum. */
function expirySeconds(expire: Duration.Input) {
  return Math.max(1, Math.ceil(capped(expire) / 1000));
}

function invalidHoldName(operation: string, name: string) {
  return new SpriteHoldError({
    operation: `${operation} ${name}`,
    detail: "hold name must contain only lowercase letters, numbers, and dashes",
  });
}

/** An HTTP client on the runtime's unix socket. */
const socketClient = (socketPath: string) =>
  NodeHttpClient.layerNodeHttpNoAgent.pipe(
    // SAFETY: Node's `Agent` merges its own options into every request's connect options
    // (`_http_agent.js` `addRequest`), so `socketPath` works there; `AgentOptions` just does not
    // declare it.
    Layer.provide(NodeHttpClient.layerAgentOptions({ socketPath } as never)),
  );

/** Calls the runtime API (virtual host `sprite`), failing with `SpriteHoldError` on unaccepted statuses. */
const spriteApi = Effect.gen(function* () {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl("http://sprite")),
  );

  return (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    accept: (status: number) => boolean,
  ) =>
    client.execute(request).pipe(
      Effect.flatMap((response) =>
        accept(response.status)
          ? Effect.succeed(response)
          : response.text.pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((body) =>
                Effect.fail(
                  new SpriteHoldError({ operation, detail: `${response.status} ${body}`.trim() }),
                ),
              ),
            ),
      ),
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new SpriteHoldError({ operation, detail: error.message })),
      ),
    );
});

const now = Effect.clockWith((clock) => clock.currentTimeMillis);

export class SpriteHolds extends Context.Service<SpriteHolds, SpriteHoldsInterface>()(
  "@remote-opencode/SpriteHolds",
) {
  /** Sprites 1: one Sprite Task per name, over the Tasks API on the runtime's socket. */
  static readonly layerTasks = (socketPath: string = SPRITE_API_SOCKET) =>
    Layer.effect(
      SpriteHolds,
      Effect.gen(function* () {
        const call = yield* spriteApi;

        return SpriteHolds.of({
          hold: (name, expire) =>
            HttpClientRequest.put(`/v1/tasks/${encodeURIComponent(name)}`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ expire: expirySeconds(expire) }),
              (request) => call(`PUT ${name}`, request, (status) => status < 300),
              Effect.asVoid,
            ),
          release: (name) =>
            call(
              `DELETE ${name}`,
              HttpClientRequest.delete(`/v1/tasks/${encodeURIComponent(name)}`),
              (status) => status < 300 || status === 404,
            ).pipe(Effect.asVoid),
          list: call("GET", HttpClientRequest.get("/v1/tasks"), (status) => status === 200).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(TaskList)),
            Effect.map(({ tasks }) =>
              tasks.map((task) => ({ name: task.name, expiresAt: task.expires_at })),
            ),
            Effect.catchTag("SchemaError", (error) =>
              Effect.fail(new SpriteHoldError({ operation: "GET", detail: error.message })),
            ),
            Effect.catchTag("HttpClientError", (error) =>
              Effect.fail(new SpriteHoldError({ operation: "GET", detail: error.message })),
            ),
          ),
        });
      }),
    ).pipe(Layer.provide(socketClient(socketPath)));

  /**
   * Sprites 2: the named holds merged into the Sprite's one keep-awake lease, over any HTTP client
   * that reaches the runtime socket. The Sprite keeps only the lease, so the names and their ends
   * live here; every write sets the lease to the furthest live end (at most an hour away), and
   * the last release deletes it. A Brain that dies leaves the lease to lapse at that end.
   */
  static readonly layerKeepAwakeClient = Layer.effect(
    SpriteHolds,
    Effect.gen(function* () {
      const call = yield* spriteApi;
      const ends = yield* Ref.make<Readonly<Record<string, number>>>({});
      // The lease is one value: serialize so a stale write never lands after a newer one.
      const lock = yield* Semaphore.make(1);

      const live = (at: number) =>
        Ref.updateAndGet(ends, (held) =>
          Object.fromEntries(Object.entries(held).filter(([, end]) => end > at)),
        );

      /** Sets the lease to cover the furthest live end, or deletes it when nothing is held. */
      const write = Effect.gen(function* () {
        const at = yield* now;
        const furthest = Math.max(0, ...Object.values(yield* live(at)));

        if (furthest <= at) {
          yield* call(
            "DELETE keep-awake",
            HttpClientRequest.delete("/v1/self/keep-awake"),
            (status) => status < 300 || status === 404,
          );

          return;
        }

        yield* HttpClientRequest.post("/v1/self/keep-awake").pipe(
          HttpClientRequest.bodyJsonUnsafe({ duration_ms: Math.max(1, capped(furthest - at)) }),
          (request) => call("POST keep-awake", request, (status) => status < 300),
        );
      });

      return SpriteHolds.of({
        hold: (name, expire) => {
          if (!isSpriteHoldName(name)) return Effect.fail(invalidHoldName("hold", name));

          return lock.withPermits(1)(
            Effect.gen(function* () {
              const at = yield* now;

              yield* Ref.update(ends, (held) => ({ ...held, [name]: at + capped(expire) }));
              yield* write;
            }),
          );
        },
        release: (name) => {
          if (!isSpriteHoldName(name)) return Effect.fail(invalidHoldName("release", name));

          return lock.withPermits(1)(
            Effect.gen(function* () {
              const was = yield* Ref.modify(ends, (held) => {
                const { [name]: end, ...rest } = held;

                return [end, rest];
              });

              // Releasing a name nobody holds changes nothing, so it writes nothing.
              if (was !== undefined) yield* write;
            }),
          );
        },
        list: Effect.gen(function* () {
          const held = yield* live(yield* now);

          return Object.entries(held).map(([name, end]) => ({
            name,
            expiresAt: new Date(end).toISOString(),
          }));
        }),
      });
    }),
  );

  /** Sprites 2: the keep-awake lease on the runtime's socket. */
  static readonly layerKeepAwake = (socketPath: string = SPRITE_API_SOCKET) =>
    SpriteHolds.layerKeepAwakeClient.pipe(Layer.provide(socketClient(socketPath)));

  /** The Sprite's holds for `mode` on the runtime's socket. */
  static readonly layerFor = (mode: SpriteHoldsMode, socketPath: string = SPRITE_API_SOCKET) =>
    mode === "keep-awake"
      ? SpriteHolds.layerKeepAwake(socketPath)
      : SpriteHolds.layerTasks(socketPath);

  /**
   * Named holds in memory with the runtime's semantics (upsert, idempotent release, expiry on
   * the Effect clock), so tests can drive time and read what is held.
   */
  static readonly layerMemory = Layer.effect(
    SpriteHolds,
    Effect.gen(function* () {
      const holds = yield* Ref.make<Readonly<Record<string, number>>>({});

      const live = Effect.gen(function* () {
        const at = yield* now;

        return yield* Ref.updateAndGet(holds, (held) =>
          Object.fromEntries(Object.entries(held).filter(([, expires]) => expires > at)),
        );
      });

      return SpriteHolds.of({
        hold: (name, expire) => {
          if (!isSpriteHoldName(name)) return Effect.fail(invalidHoldName("hold", name));

          return Effect.gen(function* () {
            const at = yield* now;

            yield* Ref.update(holds, (held) => ({
              ...held,
              [name]: at + expirySeconds(expire) * 1000,
            }));
          });
        },
        release: (name) => {
          if (!isSpriteHoldName(name)) return Effect.fail(invalidHoldName("release", name));

          return Ref.update(holds, (held) =>
            Object.fromEntries(Object.entries(held).filter(([hold]) => hold !== name)),
          );
        },
        list: live.pipe(
          Effect.map((held) =>
            Object.entries(held).map(([name, expires]) => ({
              name,
              expiresAt: new Date(expires).toISOString(),
            })),
          ),
        ),
      });
    }),
  );

  /** Not on a Sprite (local development): nothing pauses, so holds only log. */
  static readonly layerNone = Layer.succeed(
    SpriteHolds,
    SpriteHolds.of({
      hold: (name) => Effect.logDebug("no Sprite runtime: hold not taken", { name }),
      release: () => Effect.void,
      list: Effect.succeed([]),
    }),
  );
}
