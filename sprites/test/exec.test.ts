import { Layer } from "effect";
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

describe("ExecSocket.layerWebSocket", () => {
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
