// Tests run Effects at the Vitest boundary (`Effect.runPromise`), and the fake `fetch`es implement
// fetch's Promise contract; both are outside the Effect architecture rules' scope.
import { Sprites } from "@remote-opencode/sprites";
import { Effect, Layer, Redacted, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SpriteExec, type ExecCall } from "../src/sprites-exec.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const credential = { prefix: "sbx-", token: Redacted.make("exec-secret") } as const;

/** What the fake Sprite does with an upgrade: accept it, or refuse with an error echoing the token. */
type Answer = "accept" | "refuse";

interface Implementation {
  readonly name: string;
  /** A SpriteExec Layer whose Sprite answers every upgrade with `answer`, recording calls. */
  readonly sprite: (answer: Answer) => {
    readonly layer: Layer.Layer<SpriteExec>;
    readonly calls: Array<ExecCall>;
    /** The Sprite's end of the socket, for sending frames to the caller. */
    readonly remote: WebSocket;
  };
}

const socketPair = () => {
  const pair = new WebSocketPair();
  pair[1].accept();

  return [pair[0], pair[1]] as const;
};

/** Production Layer with the platform `fetch` replaced. */
const withFetch = (fetch: typeof globalThis.fetch) =>
  SpriteExec.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));

const upgrade: Implementation = {
  name: "layer (fetch upgrade)",
  sprite: (answer) => {
    const calls: Array<ExecCall> = [];
    const [local, remote] = socketPair();

    const layer = withFetch((input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const [command, ...rest] = url.searchParams.getAll("cmd");
      calls.push({
        name: decodeURIComponent(url.pathname.split("/")[3]!),
        command: [command!, ...rest],
      });

      return answer === "refuse"
        ? Promise.reject(new Error("Bearer exec-secret"))
        : Promise.resolve(new Response(null, { status: 101, webSocket: local }));
    });

    return { layer, calls, remote };
  },
};

const memory: Implementation = {
  name: "layerTest",
  sprite: (answer) => {
    const calls: Array<ExecCall> = [];
    const [local, remote] = socketPair();

    const layer = SpriteExec.layerTest((call) =>
      Effect.suspend(() => {
        calls.push(call);

        return answer === "refuse"
          ? Effect.fail(new Error("Bearer exec-secret"))
          : Effect.succeed(local);
      }),
    );

    return { layer, calls, remote };
  },
};

const open = (layer: Layer.Layer<SpriteExec>, name: string, argv: readonly string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const exec = yield* SpriteExec;

      return yield* exec.open(credential, name, argv);
    }).pipe(Effect.scoped, Effect.result, Effect.provide(layer)),
  );

/** The data of the next message `ws` receives once `send` has run. */
const nextMessage = (ws: WebSocket, send: () => void) =>
  Effect.callback<ArrayBuffer>((resume) => {
    ws.addEventListener("message", (event) => resume(Effect.succeed(event.data)));
    send();
  });

for (const implementation of [upgrade, memory]) {
  describe(`SpriteExec contract: ${implementation.name}`, () => {
    it("refuses cross-prefix names and malformed commands before any upgrade", async () => {
      const { layer, calls } = implementation.sprite("accept");

      for (const [name, argv] of [
        ["brain-one", ["true"]],
        ["sbx-one", []],
        ["sbx-one", ["bad\0command"]],
      ] as const)
        expect(Result.isFailure(await open(layer, name, argv))).toBe(true);

      expect(calls).toEqual([]);
    });

    it("reports a refused upgrade without retaining secrets", async () => {
      const { layer, calls } = implementation.sprite("refuse");
      const failed = await open(layer, "sbx-one", ["true"]);

      expect(calls).toEqual([{ name: "sbx-one", command: ["true"] }]);
      expect(Result.getFailure(failed)).toMatchObject({ value: { reason: "upstream" } });
      expect(JSON.stringify(failed)).not.toContain("exec-secret");
    });

    it("receives binary output and closes the socket with its scope", async () => {
      const { layer, calls, remote } = implementation.sprite("accept");

      const socket = await Effect.runPromise(
        Effect.gen(function* () {
          const exec = yield* SpriteExec;
          const ws = yield* exec.open(credential, "sbx-one", ["printf", "hello & world"]);

          const data = yield* nextMessage(ws, () => remote.send(new Uint8Array([1, 104, 105])));

          expect([...new Uint8Array(data)]).toEqual([1, 104, 105]);

          return ws;
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );

      expect(socket.readyState).not.toBe(WebSocket.OPEN);
      expect(calls).toEqual([{ name: "sbx-one", command: ["printf", "hello & world"] }]);
      remote.close();
    });
  });
}

describe("SpriteExec.layer", () => {
  it("upgrades with the restricted Bearer token, without following redirects", async () => {
    const [local, remote] = socketPair();
    let outgoing: Request | undefined;

    const layer = withFetch((input, init) => {
      outgoing = new Request(input, init);

      return Promise.resolve(new Response(null, { status: 101, webSocket: local }));
    });

    expect(Result.isSuccess(await open(layer, "sbx-one", ["printf", "hello & world"]))).toBe(true);

    const url = new URL(outgoing!.url);
    expect(url.origin + url.pathname).toBe("https://api.sprites.dev/v1/sprites/sbx-one/exec");
    expect(url.searchParams.getAll("cmd")).toEqual(["printf", "hello & world"]);
    expect(url.searchParams.get("path")).toBe("printf");
    expect(url.searchParams.get("stdin")).toBe("true");
    expect(outgoing!.headers.get("Authorization")).toBe("Bearer exec-secret");
    expect(outgoing!.headers.get("Upgrade")).toBe("websocket");
    expect(outgoing!.redirect).toBe("manual");
    remote.close();
  });

  it("treats a non-upgrade response as upstream failure without retaining its body", async () => {
    for (const status of [200, 302, 401, 403]) {
      const layer = withFetch(() =>
        Promise.resolve(new Response("Bearer exec-secret", { status })),
      );

      const failed = await open(layer, "sbx-one", ["true"]);

      expect(Result.getFailure(failed)).toMatchObject({ value: { reason: "upstream" } });
      expect(JSON.stringify(failed)).not.toContain("exec-secret");
    }
  });
});

it("runs the real SDK in workerd using restricted Bearer headers and private creation", async () => {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));

    return Response.json({
      id: "sprite-1",
      name: "sbx-worker",
      status: "cold",
      labels: ["sandbox"],
    });
  });

  const created = Effect.gen(function* () {
    const sprites = yield* Sprites;

    return yield* sprites.create("sbx-worker", ["sandbox"]);
  }).pipe(Effect.provide(Sprites.layer({ prefix: "sbx-", token: Redacted.make("fixture-sbx") })));

  expect(await Effect.runPromise(created)).toMatchObject({
    name: "sbx-worker",
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.headers.get("Authorization")).toBe("Bearer fixture-sbx");
  expect(calls[0]!.headers.get("User-Agent")).toBe("sprites-js/0.2.3");
  expect(await calls[0]!.json()).toEqual({
    name: "sbx-worker",
    url_settings: { auth: "sprite", private_access: "admins" },
    labels: ["sandbox"],
  });
});
