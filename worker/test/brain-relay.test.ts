import { Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { describe, expect, test } from "vite-plus/test";
import { BrainRelay } from "../src/brain-relay.ts";
import { BrainRpc } from "../src/brain-rpc.ts";

const connection = {
  origin: "https://brain-fixture.sprites.app",
  token: Redacted.make("restricted-brain-token"),
  password: Redacted.make("brain-password"),
};

const pty = (cwd: string) => ({
  location: { directory: "/projects/one" },
  data: {
    id: "pty_one",
    command: "/bin/bash",
    args: [],
    cwd,
    title: "Sandbox",
    status: "running",
    pid: 123,
  },
});

for (const implementation of ["platform", "http-client"]) {
  describe(`BrainRelay contract: ${implementation}`, () => {
    const layer = (fetch: typeof globalThis.fetch) => {
      const platform = FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
      );

      const transport =
        implementation === "platform"
          ? BrainRelay.layer(connection)
          : BrainRelay.layerHttp(connection).pipe(
              Layer.provide(BrainRpc.layerHttp(connection)),
              Layer.provide(platform),
            );

      return transport.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));
    };

    const relay = (request: Request, fetch: typeof globalThis.fetch) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const relay = yield* BrainRelay;

          return yield* relay.relay(request);
        }).pipe(Effect.provide(layer(fetch))),
      );

    test("Pty upgrades carry text/binary and close frames without exposing credentials", async () => {
      let upstream: Request | undefined;

      const response = await relay(
        new Request(
          "http://localhost/api/oc/api/pty/pty_one/connect?location[directory]=/projects/one&ticket=fixture",
          {
            headers: { Upgrade: "websocket", Origin: "http://localhost" },
          },
        ),
        async (input, init) => {
          const request = new Request(input, init);
          const path = new URL(request.url).pathname;

          if (path.includes("/api/rpc/")) {
            const body = Schema.decodeUnknownSync(
              Schema.Struct({ input: BrainGatewayAuthorizeInput }),
            )(await request.json());

            expect(body.input.directory).toBe("/projects/one");

            return Response.json({ output: { allowed: true } });
          }

          if (path === "/api/pty/pty_one") return Response.json(pty("/projects/one"));
          upstream = request;
          const pair = new WebSocketPair();
          pair[1].binaryType = "arraybuffer";
          pair[1].accept();
          pair[1].addEventListener("message", (event) => pair[1].send(event.data));

          return new Response(null, {
            status: 101,
            webSocket: pair[0],
            headers: { "Set-Cookie": "private=secret" },
          });
        },
      );

      expect(response.status).toBe(101);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect(upstream!.headers.get("Origin")).toBe("https://brain-fixture.sprites.app");
      expect(upstream!.headers.get("Authorization")).toBe("Bearer restricted-brain-token");
      const socket = response.webSocket!;
      socket.binaryType = "arraybuffer";
      socket.accept();

      const text = new Promise<MessageEvent>((resolve) =>
        socket.addEventListener("message", resolve, { once: true }),
      );

      socket.send("terminal input");
      expect((await text).data).toBe("terminal input");

      const binary = new Promise<MessageEvent>((resolve) =>
        socket.addEventListener("message", resolve, { once: true }),
      );

      socket.send(new Uint8Array([1, 2, 3]).buffer);
      expect(new Uint8Array((await binary).data)).toEqual(new Uint8Array([1, 2, 3]));

      const closed = new Promise<CloseEvent>((resolve) =>
        socket.addEventListener("close", resolve, { once: true }),
      );

      socket.close(1000, "done");
      expect((await closed).code).toBe(1000);
    });
  });
}
