import { ExecSocket, Sprites } from "@remote-opencode/sprites";
import { Effect, Layer, Redacted } from "effect";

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

        const result = yield* sprites.exec(name, ["printf", "ticket30-worker-ok"]);

        return Response.json({ name: info.name, stdout: result.stdout });
      }).pipe(Effect.provide(Sprites.layer(credential).pipe(Layer.provide(ExecSocket.layerFetch)))),
    );
  },
};
