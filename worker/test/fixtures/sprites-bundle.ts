import { Sprites } from "@remote-opencode/sprites";
import { Effect, Layer, Redacted } from "effect";
import { SpriteExec } from "../../src/sprites-exec.ts";

/** Reads the exec socket's stdout frames until the exit frame. */
const stdoutUntilExit = (socket: WebSocket) =>
  Effect.callback<string, Error>((resume) => {
    const decoder = new TextDecoder();
    let stdout = "";

    socket.addEventListener("message", (event) => {
      const frame = new Uint8Array(event.data);

      if (frame[0] === 1) stdout += decoder.decode(frame.subarray(1), { stream: true });

      if (frame[0] === 3) resume(Effect.succeed(stdout));
    });
    socket.addEventListener("error", () => resume(Effect.fail(new Error("Exec socket failed"))));
    socket.addEventListener("close", () =>
      resume(Effect.fail(new Error("Exec closed before exit"))),
    );
  });

/** Local-only fixture; never added to the product Worker's route table. */
export default {
  // effect-boundary: the Workers fetch export of the emitted-bundle fixture
  fetch(request: Request) {
    const url = new URL(request.url);
    const name = url.searchParams.get("name") ?? "sbx-bundle";
    const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "bundle-fixture";
    const credential = { prefix: "sbx-", token: Redacted.make(token) } as const;

    return Effect.runPromise(
      Effect.gen(function* () {
        const sprites = yield* Sprites;
        const info = yield* sprites.get(name);

        if (url.pathname !== "/exec") return Response.json(info);

        const exec = yield* SpriteExec;

        const stdout = yield* Effect.scoped(
          exec
            .open(credential, name, ["printf", "ticket30-worker-ok"])
            .pipe(Effect.flatMap(stdoutUntilExit), Effect.timeout("30 seconds")),
        );

        return Response.json({ name: info.name, stdout });
      }).pipe(Effect.provide(Layer.merge(Sprites.layer(credential), SpriteExec.layer))),
    );
  },
};
