import { makeSprites } from "@remote-opencode/sprites";
import { Effect, Redacted } from "effect";
import { openSpriteExec } from "../../src/sprites-exec.ts";

/** Local-only fixture; never added to the product Worker's route table. */
export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    const name = url.searchParams.get("name") ?? "sbx-bundle";
    const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "bundle-fixture";
    const credential = { prefix: "sbx-", token: Redacted.make(token) } as const;
    const sprites = makeSprites(credential);
    const info = await Effect.runPromise(sprites.get(name));

    if (url.pathname !== "/exec") return Response.json(info);

    const output = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const socket = yield* openSpriteExec(credential, name, ["printf", "ticket30-worker-ok"]);

          return yield* Effect.promise(
            () =>
              new Promise<string>((resolve, reject) => {
                const decoder = new TextDecoder();
                let stdout = "";

                socket.addEventListener("message", (event) => {
                  const frame = new Uint8Array(event.data);

                  if (frame[0] === 1) stdout += decoder.decode(frame.subarray(1), { stream: true });

                  if (frame[0] === 3) resolve(stdout);
                });
                socket.addEventListener("error", () => reject(new Error("Exec socket failed")));
                socket.addEventListener("close", () =>
                  reject(new Error("Exec closed before exit")),
                );
              }),
          );
        }).pipe(Effect.timeout("30 seconds")),
      ),
    );

    return Response.json({ name: info.name, stdout: output });
  },
};
