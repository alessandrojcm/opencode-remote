import { SPRITES_API_URL } from "@remote-opencode/sprites-api";
import { Context, Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Socket from "effect/socket/Socket";

/** A finished command: its decoded output and exit status. A nonzero exit is a result. */
export interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** One command for one Sprite, already through the prefix guard and argv validation. */
export interface ExecCall {
  readonly name: string;
  readonly command: readonly [string, ...string[]];
}

export class ExecSocketError extends Schema.TaggedError<ExecSocketError>()("ExecSocketError", {
  /** Why the session ended without an exit status; never upstream text or credentials. */
  reason: Schema.Literals(["connect", "closed", "malformed", "output-limit", "timeout"]),
}) {}

/**
 * Dials the Sprites exec endpoint (`GET /v1/sprites/{name}/exec` upgraded to a WebSocket) with a
 * Bearer token. Standard browser-style WebSocket constructors cannot send `Authorization`, so how
 * the authenticated upgrade happens is the seam: handshake headers on Node, a `fetch` upgrade on
 * workerd, or an in-memory Sprite in tests. The socket dials when its reader is acquired.
 */
export interface ExecSocketInterface {
  readonly connect: (
    call: ExecCall,
    token: Redacted.Redacted<string>,
  ) => Effect.Effect<Socket.Socket>;
}

/** The exec URL: non-TTY, each argument a `cmd`, stdin open until the end-of-stdin frame. */
export function execUrl({ name, command }: ExecCall) {
  const url = new URL(`${SPRITES_API_URL}/v1/sprites/${encodeURIComponent(name)}/exec`);

  for (const arg of command) url.searchParams.append("cmd", arg);

  url.searchParams.set("path", command[0]);
  url.searchParams.set("stdin", "true");

  return url;
}

const OPEN_TIMEOUT = "30 seconds";

/** workerd's server-side end of a `fetch` upgrade: a WebSocket that must be accepted first. */
interface UpgradedSocket extends Socket.WebSocketLike {
  accept(): void;
}

const openError = (cause: unknown) =>
  new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) });

export class ExecSocket extends Context.Service<ExecSocket, ExecSocketInterface>()(
  "@remote-opencode/ExecSocket",
) {
  /**
   * Dials with the `Socket.WebSocketConstructor` in context, sending `Authorization` as a
   * handshake header. On Node provide `NodeSocket.layerWebSocketConstructor` from
   * `@effect/platform-node`: it passes `headers` to Node's global (undici) `WebSocket` as its
   * `WebSocketInit`. Browser and workerd constructors cannot send headers; use `layerFetch`.
   */
  static readonly layerWebSocket = Layer.effect(
    ExecSocket,
    Effect.gen(function* () {
      const construct = yield* Socket.WebSocketConstructor;

      return ExecSocket.of({
        connect: (call, token) => {
          const url = execUrl(call);
          url.protocol = "wss:";

          return Socket.makeWebSocket(url.toString(), {
            openTimeout: OPEN_TIMEOUT,
            headers: { Authorization: `Bearer ${Redacted.value(token)}` },
          }).pipe(Effect.provideService(Socket.WebSocketConstructor, construct));
        },
      });
    }),
  );

  /**
   * workerd: an authenticated `fetch` upgrade through `FetchHttpClient.Fetch` (the platform
   * `fetch` unless a test provides one), whose `Response.webSocket` is accepted and closed with
   * the reader's scope. Not `HttpClient`: its response hides the raw `Response`, and
   * `FetchHttpClient` refuses upgrade requests.
   */
  static readonly layerFetch = Layer.effect(
    ExecSocket,
    Effect.gen(function* () {
      const fetch = yield* FetchHttpClient.Fetch;

      const upgrade = (call: ExecCall, token: Redacted.Redacted<string>) =>
        Effect.gen(function* () {
          const response = yield* Effect.tryPromise({
            try: (signal) =>
              fetch(execUrl(call), {
                headers: { Authorization: `Bearer ${Redacted.value(token)}`, Upgrade: "websocket" },
                redirect: "manual",
                signal,
              }),
            catch: openError,
          }).pipe(
            Effect.timeoutOrElse({
              duration: OPEN_TIMEOUT,
              orElse: () => Effect.fail(openError("timeout")),
            }),
          );

          // SAFETY: workerd's `Response` carries an accepted upgrade's socket as `webSocket`
          // (Workers runtime API); elsewhere it is undefined, which the status check refuses.
          const socket = (response as Response & { readonly webSocket?: UpgradedSocket | null })
            .webSocket;

          if (response.status === 101 && socket) {
            socket.accept();

            return socket;
          }

          const body = response.body;

          if (body) yield* Effect.tryPromise(() => body.cancel()).pipe(Effect.ignore);

          return yield* Effect.fail(openError(response.status));
        });

      return ExecSocket.of({
        connect: (call, token) =>
          Socket.fromWebSocket(
            Effect.acquireRelease(upgrade(call, token), (socket) =>
              Effect.sync(() => socket.close(1000, "Scope closed")),
            ),
          ),
      });
    }),
  );

  /** In-memory Sprites: each session is answered by `respond`, or dropped when it gives none. */
  static readonly layerTest = (respond: ExecResponder) =>
    Layer.succeed(
      ExecSocket,
      ExecSocket.of({
        connect: (call) =>
          Socket.fromWebSocket(
            Effect.acquireRelease(
              Effect.sync(() => memorySprite(call, respond)),
              (socket) => Effect.sync(() => socket.close(1000)),
            ),
          ),
      }),
    );
}

/** An in-memory Sprite's answer to one session; `undefined` closes it without an exit status. */
export type ExecResponder = (
  call: ExecCall & { readonly stdin: Uint8Array },
) => Partial<ExecResult> | undefined;

type Listener = (event: Socket.WebSocketEvent) => void;

const frame = (stream: number, data: Uint8Array) => {
  const bytes = new Uint8Array(data.length + 1);
  bytes[0] = stream;
  bytes.set(data, 1);

  return bytes;
};

/**
 * The Sprite's side of one non-TTY session, speaking the binary protocol: it collects stdin
 * frames until end-of-stdin, then answers stdout, stderr and exit frames and closes.
 */
export function memorySprite(call: ExecCall, respond: ExecResponder): Socket.WebSocketLike {
  const listeners = new Set<readonly [string, Listener]>();
  const stdin: Uint8Array[] = [];
  const encoder = new TextEncoder();
  let state = 1;

  const emit = (type: string, event: Socket.WebSocketEvent) => {
    for (const [each, listener] of Array.from(listeners)) if (each === type) listener(event);
  };

  const close = (code: number) => {
    if (state === 3) return;

    state = 3;
    emit("close", { code });
  };

  const answer = () => {
    const reply = respond({ ...call, stdin: concat(stdin) });

    if (!reply) return close(1011);

    emit("message", { data: encoder.encode(JSON.stringify({ type: "session_info", tty: false })) });

    if (reply.stdout) emit("message", { data: frame(1, encoder.encode(reply.stdout)) });

    if (reply.stderr) emit("message", { data: frame(2, encoder.encode(reply.stderr)) });

    emit("message", { data: new Uint8Array([3, reply.exitCode ?? 0]) });
    close(1000);
  };

  return {
    get readyState() {
      return state;
    },
    addEventListener: (type, listener) => {
      listeners.add([type, listener]);
    },
    removeEventListener: (type, listener) => {
      for (const entry of listeners)
        if (entry[0] === type && entry[1] === listener) listeners.delete(entry);
    },
    close: (code) => close(code ?? 1000),
    send: (data) => {
      if (!(data instanceof Uint8Array) || state !== 1) return;

      if (data[0] === 0) stdin.push(data.subarray(1));

      if (data[0] === 4) answer();
    },
  };
}

function concat(chunks: readonly Uint8Array[]) {
  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  return bytes;
}

/** Output kept per command before the session fails `output-limit` (stdout and stderr together). */
export const MAX_EXEC_OUTPUT = 16 * 1024 * 1024;

/** Stdin frames are split to this size. */
const STDIN_CHUNK = 64 * 1024;

export interface RunOptions {
  readonly timeout: Duration.Input;
  readonly stdin: Option.Option<Uint8Array>;
  /** Read only the exit status; neither stdout nor stderr is kept. */
  readonly discardOutput: boolean;
}

/**
 * Runs one non-TTY session to its exit frame: sends stdin then end-of-stdin, collects stdout and
 * stderr (text frames, such as `session_info`, are skipped), and returns the exit status. A close
 * before the exit frame is `closed`; failures keep no socket error, so no upstream text or token.
 */
export const runExec = Effect.fn("ExecSocket.run")(function* (
  socket: Socket.Socket,
  options: RunOptions,
) {
  const session = Effect.scoped(
    Effect.gen(function* () {
      const reader = yield* socket.reader.pipe(
        Effect.mapError(() => new ExecSocketError({ reason: "connect" })),
      );

      const writer = yield* socket.writer;

      const stdin = Option.getOrElse(options.stdin, () => new Uint8Array());

      for (let offset = 0; offset < stdin.length; offset += STDIN_CHUNK)
        yield* writer.write(frame(0, stdin.subarray(offset, offset + STDIN_CHUNK)));

      yield* writer.write(new Uint8Array([4]));

      const stdout: Uint8Array[] = [];
      const stderr: Uint8Array[] = [];
      let size = 0;

      for (;;) {
        const batch = yield* reader.pull;

        for (const data of batch) {
          if (!(data instanceof Uint8Array) || data.length === 0) continue;

          // An exit frame without its status byte is not a success.
          if (data[0] === 3 && data.length < 2)
            return yield* new ExecSocketError({ reason: "malformed" });

          if (data[0] === 3) {
            const decoder = new TextDecoder();

            return {
              stdout: decoder.decode(concat(stdout)),
              stderr: decoder.decode(concat(stderr)),
              exitCode: data[1]!,
            } satisfies ExecResult;
          }

          if ((data[0] !== 1 && data[0] !== 2) || options.discardOutput) continue;

          size += data.length - 1;

          if (size > MAX_EXEC_OUTPUT) return yield* new ExecSocketError({ reason: "output-limit" });

          (data[0] === 1 ? stdout : stderr).push(data.subarray(1));
        }
      }
    }),
  );

  return yield* session.pipe(
    Effect.catchTag("SocketError", () => Effect.fail(new ExecSocketError({ reason: "closed" }))),
    Effect.timeoutOrElse({
      duration: options.timeout,
      orElse: () => Effect.fail(new ExecSocketError({ reason: "timeout" })),
    }),
  );
});
