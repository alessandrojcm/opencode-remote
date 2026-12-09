import { Layer, Result } from "effect";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "vite-plus/test";
import { memorySprite } from "../src/exec.ts";
import { ExecSocket, type ExecCall, type ExecResponder } from "../src/index.ts";
import { contractSprite, execContract, execThrough } from "./exec-contract.ts";

/** What `layerWebSocket` handed its constructor, per session. */
const dialled: Array<{ url: string; options: Socket.WebSocketConstructorOptions | undefined }> = [];

/** A constructor that records the handshake and answers with an in-memory Sprite. */
const constructor = (respond: ExecResponder) =>
  Layer.succeed(Socket.WebSocketConstructor)((url, options) => {
    dialled.push({ url, options });

    const parsed = new URL(url);
    const [first, ...rest] = parsed.searchParams.getAll("cmd");

    const call: ExecCall = {
      name: decodeURIComponent(parsed.pathname.split("/")[3]!),
      command: [first!, ...rest],
    };

    return memorySprite(call, respond);
  });

const overWebSocket = (respond: ExecResponder) =>
  ExecSocket.layerWebSocket.pipe(Layer.provide(constructor(respond)));

execContract("layerTest", ExecSocket.layerTest);

execContract("layerWebSocket", overWebSocket);

/** As `memorySprite`, but its exit frame loses the status byte. */
const truncatedExit = ExecSocket.layerWebSocket.pipe(
  Layer.provide(
    Layer.succeed(Socket.WebSocketConstructor)(() => {
      const socket = memorySprite({ name: "sbx-one", command: ["true"] }, contractSprite);

      return {
        get readyState() {
          return socket.readyState;
        },
        addEventListener: (type, listener) =>
          socket.addEventListener(type, (event) =>
            listener(
              type === "message" && event.data instanceof Uint8Array && event.data[0] === 3
                ? { ...event, data: event.data.subarray(0, 1) }
                : event,
            ),
          ),
        removeEventListener: (type, listener) => socket.removeEventListener(type, listener),
        send: (data) => socket.send(data),
        close: (code, reason) => socket.close(code, reason),
      } satisfies Socket.WebSocketLike;
    }),
  ),
);

describe("ExecSocket.layerWebSocket", () => {
  it("fails an exit frame without its status byte instead of reading it as exit 0", async () => {
    const result = await execThrough(truncatedExit, ["true"]);

    expect(Result.isFailure(result)).toBe(true);
  });

  it("dials the exec URL with the Bearer token as a handshake header", async () => {
    dialled.length = 0;

    await execThrough(overWebSocket(contractSprite), ["printf", "hello & world"]);

    expect(dialled).toHaveLength(1);

    const url = new URL(dialled[0]!.url);

    expect(url.origin + url.pathname).toBe("wss://api.sprites.dev/v1/sprites/sbx-one/exec");
    expect(url.searchParams.getAll("cmd")).toEqual(["printf", "hello & world"]);
    expect(url.searchParams.get("path")).toBe("printf");
    expect(url.searchParams.get("stdin")).toBe("true");
    expect(dialled[0]!.options).toMatchObject({ headers: { Authorization: "Bearer exec-secret" } });
  });
});
