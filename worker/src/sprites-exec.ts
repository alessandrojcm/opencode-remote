import {
  checkSpriteName,
  ExecCommand,
  SpritesError,
  type RestrictedCredential,
} from "@remote-opencode/sprites";
import { Effect, Redacted, Schema } from "effect";

/** Non-TTY exec protocol socket. The caller owns framing/exit handling within the scope. */
export function openSpriteExec(
  credential: RestrictedCredential,
  name: string,
  argv: readonly string[],
  fetch: typeof globalThis.fetch = globalThis.fetch,
) {
  return Effect.gen(function* () {
    yield* checkSpriteName(credential, name);

    const command = yield* Schema.decodeUnknownEffect(ExecCommand)(argv).pipe(
      Effect.mapError(() => new SpritesError({ reason: "invalid" })),
    );

    if (!command[0]) return yield* new SpritesError({ reason: "invalid" });

    const url = new URL(`https://api.sprites.dev/v1/sprites/${encodeURIComponent(name)}/exec`);
    command.forEach((arg) => url.searchParams.append("cmd", arg));
    url.searchParams.set("path", command[0]);
    url.searchParams.set("stdin", "true");

    return yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async (signal) => {
          const response = await fetch(url, {
            headers: {
              Authorization: `Bearer ${Redacted.value(credential.token)}`,
              Upgrade: "websocket",
            },
            redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          });

          const socket = response.webSocket;

          if (response.status !== 101 || !socket) {
            await response.body?.cancel();
            throw new Error("Exec upgrade refused");
          }

          socket.binaryType = "arraybuffer";
          socket.accept();

          return socket;
        },
        catch: () => new SpritesError({ reason: "upstream" }),
      }),
      (socket) => Effect.sync(() => socket.close(1000, "Scope closed")),
    );
  });
}
