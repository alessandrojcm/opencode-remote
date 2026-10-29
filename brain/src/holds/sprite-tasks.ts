import { NodeHttpClient } from "@effect/platform-node";
import { Context, Duration, Effect, Layer, Ref, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

/** The Sprite runtime's management socket, where the Tasks API lives. */
export const SPRITE_API_SOCKET = "/.sprite/api.sock";

/** A task lasts at most an hour; the runtime refuses longer expiries. */
export const MAX_TASK_EXPIRY = Duration.hours(1);

/** Names accepted by the Sprite Tasks API. */
export const isSpriteTaskName = (name: string) => /^[a-z0-9-]+$/.test(name);

export interface SpriteTask {
  readonly name: string;
  readonly expiresAt: string;
}

/** A Tasks API call failed: the socket did not answer, or answered with an error. */
export class SpriteTaskError extends Schema.TaggedError<SpriteTaskError>()("SpriteTaskError", {
  operation: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `Sprite Tasks API ${this.operation} failed: ${this.detail}`;
  }
}

/**
 * The Sprite's own pause holds (Tasks API). While at least one task is live the Sprite keeps
 * running; a task frees the Sprite when it is removed or expires.
 */
export interface SpriteTasksInterface {
  /** Creates the named task or refreshes it, expiring `expire` from now. */
  readonly upsert: (name: string, expire: Duration.Input) => Effect.Effect<void, SpriteTaskError>;
  /** Removes the named task; one that is already gone is not an error. */
  readonly remove: (name: string) => Effect.Effect<void, SpriteTaskError>;
  /** Every live task. */
  readonly list: Effect.Effect<readonly SpriteTask[], SpriteTaskError>;
}

const TaskList = Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ name: Schema.String, expires_at: Schema.String })),
});

/** Whole seconds, at least one and at most the runtime's maximum. */
function expirySeconds(expire: Duration.Input) {
  const millis = Duration.toMillis(Duration.min(Duration.fromInputUnsafe(expire), MAX_TASK_EXPIRY));

  return Math.max(1, Math.ceil(millis / 1000));
}

function invalidTaskName(operation: string, name: string) {
  return new SpriteTaskError({
    operation: `${operation} ${name}`,
    detail: "task name must contain only lowercase letters, numbers, and dashes",
  });
}

export class SpriteTasks extends Context.Service<SpriteTasks, SpriteTasksInterface>()(
  "@remote-opencode/SpriteTasks",
) {
  /** The Tasks API over the runtime's unix socket (virtual host `sprite`). */
  static readonly layer = (socketPath: string = SPRITE_API_SOCKET) =>
    Layer.effect(
      SpriteTasks,
      Effect.gen(function* () {
        const client = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(HttpClientRequest.prependUrl("http://sprite")),
        );

        const call = (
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
                        new SpriteTaskError({
                          operation,
                          detail: `${response.status} ${body}`.trim(),
                        }),
                      ),
                    ),
                  ),
            ),
            Effect.catchTag("HttpClientError", (error) =>
              Effect.fail(new SpriteTaskError({ operation, detail: error.message })),
            ),
          );

        return SpriteTasks.of({
          upsert: (name, expire) =>
            HttpClientRequest.put(`/v1/tasks/${encodeURIComponent(name)}`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ expire: expirySeconds(expire) }),
              (request) => call(`PUT ${name}`, request, (status) => status < 300),
              Effect.asVoid,
            ),
          remove: (name) =>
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
              Effect.fail(new SpriteTaskError({ operation: "GET", detail: error.message })),
            ),
            Effect.catchTag("HttpClientError", (error) =>
              Effect.fail(new SpriteTaskError({ operation: "GET", detail: error.message })),
            ),
          ),
        });
      }),
    ).pipe(
      Layer.provide(
        NodeHttpClient.layerNodeHttpNoAgent.pipe(
          // SAFETY: Node's `Agent` merges its own options into every request's connect options
          // (`_http_agent.js` `addRequest`), so `socketPath` works there; `AgentOptions` just
          // does not declare it.
          Layer.provide(NodeHttpClient.layerAgentOptions({ socketPath } as never)),
        ),
      ),
    );

  /**
   * Tasks held in memory with the runtime's semantics (upsert, idempotent remove, expiry on
   * the Effect clock), so tests can drive time and read what is held.
   */
  static readonly layerMemory = Layer.effect(
    SpriteTasks,
    Effect.gen(function* () {
      const tasks = yield* Ref.make<Readonly<Record<string, number>>>({});

      const live = Effect.gen(function* () {
        const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);

        return yield* Ref.updateAndGet(tasks, (held) =>
          Object.fromEntries(Object.entries(held).filter(([, expires]) => expires > now)),
        );
      });

      return SpriteTasks.of({
        upsert: (name, expire) => {
          if (!isSpriteTaskName(name)) return Effect.fail(invalidTaskName("PUT", name));

          return Effect.gen(function* () {
            const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);

            yield* Ref.update(tasks, (held) => ({
              ...held,
              [name]: now + expirySeconds(expire) * 1000,
            }));
          });
        },
        remove: (name) => {
          if (!isSpriteTaskName(name)) return Effect.fail(invalidTaskName("DELETE", name));

          return Ref.update(tasks, (held) =>
            Object.fromEntries(Object.entries(held).filter(([task]) => task !== name)),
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
    SpriteTasks,
    SpriteTasks.of({
      upsert: (name) => Effect.logDebug("no Sprite runtime: task not held", { name }),
      remove: () => Effect.void,
      list: Effect.succeed([]),
    }),
  );
}
