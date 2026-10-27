import { Context, Effect, Layer, Option, Schema } from "effect";
import { OpenCodeTransport, type ApiError } from "./opencode.js";
import { Pty } from "@opencode/client/effect";

const control = Schema.fromJsonString(
  Schema.Struct({ cursor: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))) }),
);

export type TerminalEvent =
  | { readonly type: "output"; readonly text: string }
  | { readonly type: "connected" | "disconnected" | "error" };

export interface TerminalHandle {
  readonly connect: Effect.Effect<void, ApiError | TerminalError>;
  readonly resize: (rows: number, cols: number) => Effect.Effect<void, ApiError>;
  readonly send: (text: string) => Effect.Effect<void>;
  readonly close: Effect.Effect<void, ApiError | TerminalError>;
  readonly disconnect: Effect.Effect<void>;
}

export class TerminalError extends Schema.TaggedError<TerminalError>()("TerminalError", {}) {}

export class TerminalSessions extends Context.Service<
  TerminalSessions,
  {
    readonly open: (
      directory: string,
      emit: (event: TerminalEvent) => void,
      existing?: Pty.ID,
    ) => Effect.Effect<TerminalHandle, ApiError | TerminalError>;
    readonly list: (
      directory: string,
    ) => Effect.Effect<readonly Pty.Info[], ApiError | TerminalError>;
    readonly remove: (
      directory: string,
      id: Pty.ID,
    ) => Effect.Effect<void, ApiError | TerminalError>;
  }
>()("@remote-opencode/pwa/TerminalSessions") {
  static layer(origin: string) {
    return Layer.effect(
      this,
      Effect.gen(function* () {
        const api = yield* OpenCodeTransport;

        const owner = Effect.try({
          try: () => {
            const key = "remote-opencode.terminal-owner";
            const existing = localStorage.getItem(key);

            if (existing && Schema.is(Schema.String.check(Schema.isUUID(4)))(existing))
              return existing;
            const created = crypto.randomUUID();
            localStorage.setItem(key, created);

            return created;
          },
          catch: () => new TerminalError(),
        });

        const key = (directory: string) =>
          `remote-opencode.terminal:${encodeURIComponent(directory)}:`;

        const read = (directory: string) =>
          Effect.try({
            try: () => {
              const ids: Pty.ID[] = [];
              const prefix = key(directory);

              for (let index = 0; index < localStorage.length; index++) {
                const item = localStorage.key(index);

                if (!item?.startsWith(prefix)) continue;
                const id = Schema.decodeUnknownOption(Pty.ID)(item.slice(prefix.length));

                if (Option.isSome(id)) ids.push(id.value);
              }

              return ids;
            },
            catch: () => new TerminalError(),
          });

        const save = (directory: string, id: Pty.ID) =>
          Effect.try({
            try: () => localStorage.setItem(`${key(directory)}${id}`, "1"),
            catch: () => new TerminalError(),
          });

        const forget = (directory: string, id: Pty.ID) =>
          Effect.try({
            try: () => localStorage.removeItem(`${key(directory)}${id}`),
            catch: () => new TerminalError(),
          });

        return TerminalSessions.of({
          list: Effect.fn("TerminalSessions.list")(function* (directory) {
            const titlePrefix = `Remote PWA ${yield* owner} `;
            const ids = yield* read(directory);
            const ptys = yield* api.listPtys(directory);

            return ptys.filter((pty) => ids.includes(pty.id) || pty.title.startsWith(titlePrefix));
          }),
          remove: Effect.fn("TerminalSessions.remove")(function* (directory, id) {
            const titlePrefix = `Remote PWA ${yield* owner} `;
            const ids = yield* read(directory);

            if (!ids.includes(id)) {
              const ptys = yield* api.listPtys(directory);

              if (!ptys.some((pty) => pty.id === id && pty.title.startsWith(titlePrefix)))
                return yield* new TerminalError();
            }

            yield* api.removePty(directory, id);
            yield* forget(directory, id);
          }),
          open: Effect.fn("TerminalSessions.open")(function* (directory, emit, existing) {
            const titlePrefix = `Remote PWA ${yield* owner} `;
            const ids = yield* read(directory);

            if (existing && !ids.includes(existing)) {
              const ptys = yield* api.listPtys(directory);

              if (!ptys.some((pty) => pty.id === existing && pty.title.startsWith(titlePrefix)))
                return yield* new TerminalError();
            }

            const ptyID =
              existing ??
              (yield* api.createPty(directory, `${titlePrefix}${crypto.randomUUID()}`)).id;

            if (!existing) {
              yield* save(directory, ptyID).pipe(
                Effect.catch((error) =>
                  api.removePty(directory, ptyID).pipe(Effect.andThen(Effect.fail(error))),
                ),
              );
            }

            let cursor = 0;
            let socket: WebSocket | undefined;
            let closed = false;

            const connect = Effect.gen(function* () {
              const ticket = yield* api.ptyToken(directory, ptyID);

              if (closed) return;
              const url = new URL(`/api/oc/api/pty/${encodeURIComponent(ptyID)}/connect`, origin);
              url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
              url.searchParams.set("location[directory]", directory);
              url.searchParams.set("ticket", ticket);
              url.searchParams.set("cursor", String(cursor));

              const ws = yield* Effect.try({
                try: () => new WebSocket(url),
                catch: () => new TerminalError(),
              });

              socket = ws;
              ws.binaryType = "arraybuffer";
              ws.onopen = () => emit({ type: "connected" });
              ws.onclose = () => {
                if (!closed && socket === ws) emit({ type: "disconnected" });
              };

              ws.onerror = () => {
                if (!closed) emit({ type: "error" });
              };

              ws.onmessage = (event) => {
                if (event.data instanceof ArrayBuffer) {
                  const bytes = new Uint8Array(event.data);

                  if (bytes[0] !== 0) return;

                  const frame = Schema.decodeUnknownOption(control)(
                    new TextDecoder().decode(bytes.subarray(1)),
                  );

                  if (Option.isSome(frame)) cursor = frame.value.cursor ?? cursor;
                  else emit({ type: "error" });

                  return;
                }

                if (Schema.is(Schema.String)(event.data)) {
                  cursor += event.data.length;
                  emit({ type: "output", text: event.data });
                }
              };
            });

            return {
              connect,
              resize: (rows, cols) => api.resizePty(directory, ptyID, rows, cols),
              send: (text) =>
                Effect.sync(() => {
                  if (socket?.readyState === WebSocket.OPEN) socket.send(text);
                }),
              disconnect: Effect.sync(() => {
                closed = true;

                if (socket) {
                  socket.onopen = null;
                  socket.onclose = null;
                  socket.onerror = null;
                  socket.onmessage = null;
                  socket.close();
                  socket = undefined;
                }
              }),
              close: Effect.gen(function* () {
                closed = true;
                socket?.close();
                yield* api.removePty(directory, ptyID);
                yield* forget(directory, ptyID);
              }),
            } satisfies TerminalHandle;
          }),
        });
      }),
    );
  }
  static layerTest(
    open: (
      directory: string,
      emit: (event: TerminalEvent) => void,
    ) => Effect.Effect<TerminalHandle, ApiError>,
  ) {
    return Layer.succeed(
      this,
      this.of({ open, list: () => Effect.succeed([]), remove: () => Effect.void }),
    );
  }
}
