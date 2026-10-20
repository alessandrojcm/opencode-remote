import {
  checkSpriteName,
  ExecCommand,
  SpritesError,
  type RestrictedCredential,
} from "@remote-opencode/sprites";
import { Context, Effect, Layer, Redacted, Schema, type Scope } from "effect";
import { FetchHttpClient } from "effect/http";

/** An exec request that passed the prefix guard and argv validation. */
export interface ExecCall {
  readonly name: string;
  readonly command: readonly [string, ...string[]];
}

export interface SpriteExecInterface {
  /**
   * Opens a non-TTY exec protocol socket running `argv` on Sprite `name`. The caller owns
   * framing and exit handling; the socket closes with the scope. Failures never retain upstream
   * details.
   */
  readonly open: (
    credential: RestrictedCredential,
    name: string,
    argv: readonly string[],
  ) => Effect.Effect<WebSocket, SpritesError, Scope.Scope>;
}

/** In-memory Sprites for `layerTest`: the socket a Sprite answers `call` with, or a refusal. */
export type ExecResponder = (call: ExecCall) => Effect.Effect<WebSocket, unknown>;

const upstream = () => new SpritesError({ reason: "upstream" });

/** The prefix guard and argv validation every Layer applies before any upgrade. */
const execCall = Effect.fn("SpriteExec.validate")(function* (
  credential: RestrictedCredential,
  name: string,
  argv: readonly string[],
) {
  yield* checkSpriteName(credential, name);

  const command = yield* Schema.decodeUnknownEffect(ExecCommand)(argv).pipe(
    Effect.mapError(() => new SpritesError({ reason: "invalid" })),
  );

  return { name, command } satisfies ExecCall;
});

/** Accepts binary frames on `socket` and closes it when the scope closes. */
const acceptScoped = (socket: WebSocket) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      socket.binaryType = "arraybuffer";
      socket.accept();

      return socket;
    }),
    (accepted) => Effect.sync(() => accepted.close(1000, "Scope closed")),
  );

const execUrl = ({ name, command }: ExecCall) => {
  const url = new URL(`https://api.sprites.dev/v1/sprites/${encodeURIComponent(name)}/exec`);
  command.forEach((arg) => url.searchParams.append("cmd", arg));
  url.searchParams.set("path", command[0]);
  url.searchParams.set("stdin", "true");

  return url;
};

/**
 * The workerd exec transport. The Node SDK's `Sprites.exec` passes headers to the WebSocket
 * constructor, which workerd lacks; this upgrades over `fetch` instead.
 */
export class SpriteExec extends Context.Service<SpriteExec, SpriteExecInterface>()(
  "@remote-opencode/SpriteExec",
) {
  /**
   * Production: an authenticated `fetch` upgrade through `FetchHttpClient.Fetch` (the platform
   * `fetch` unless a test provides one). Not `HttpClient`: its response hides the raw `Response`,
   * and with it workerd's `Response.webSocket`.
   */
  static readonly layer = Layer.effect(
    SpriteExec,
    Effect.gen(function* () {
      const fetch = yield* FetchHttpClient.Fetch;

      const open = Effect.fn("SpriteExec.open")(function* (
        credential: RestrictedCredential,
        name: string,
        argv: readonly string[],
      ) {
        const call = yield* execCall(credential, name, argv);

        const response = yield* Effect.tryPromise((signal) =>
          fetch(execUrl(call), {
            headers: {
              Authorization: `Bearer ${Redacted.value(credential.token)}`,
              Upgrade: "websocket",
            },
            redirect: "manual",
            signal,
          }),
        ).pipe(Effect.timeout("30 seconds"), Effect.mapError(upstream));

        const socket = response.webSocket;

        if (response.status !== 101 || !socket) {
          const body = response.body;

          if (body) yield* Effect.tryPromise(() => body.cancel()).pipe(Effect.ignore);

          return yield* upstream();
        }

        return yield* acceptScoped(socket);
      });

      return SpriteExec.of({ open });
    }),
  );

  /** In-memory Sprites: the same guard and validation, upgrades answered by `respond`. */
  static readonly layerTest = (respond: ExecResponder) =>
    Layer.succeed(
      SpriteExec,
      SpriteExec.of({
        open: Effect.fn("SpriteExec.open")(function* (credential, name, argv) {
          const call = yield* execCall(credential, name, argv);
          const socket = yield* respond(call).pipe(Effect.mapError(upstream));

          return yield* acceptScoped(socket);
        }),
      }),
    );
}
