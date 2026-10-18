import { makeSprites } from "@remote-opencode/sprites";
import { Effect, Redacted, Result } from "effect";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { openSpriteExec } from "../src/sprites-exec.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("rejects cross-prefix exec and malformed commands before upgrade, and redacts handshake errors", async () => {
  let calls = 0;
  const credential = { prefix: "sbx-", token: Redacted.make("exec-secret") } as const;

  const fetch: typeof globalThis.fetch = async () => {
    calls++;
    throw new Error("Bearer exec-secret");
  };

  for (const operation of [
    openSpriteExec(credential, "brain-one", ["true"], fetch),
    openSpriteExec(credential, "sbx-one", [], fetch),
    openSpriteExec(credential, "sbx-one", ["bad\0command"], fetch),
  ]) {
    expect(Result.isFailure(await Effect.runPromise(Effect.result(Effect.scoped(operation))))).toBe(
      true,
    );
  }

  expect(calls).toBe(0);

  const failed = await Effect.runPromise(
    Effect.result(Effect.scoped(openSpriteExec(credential, "sbx-one", ["true"], fetch))),
  );

  expect(Result.getFailure(failed)).toMatchObject({ value: { reason: "upstream" } });
  expect(JSON.stringify(failed)).not.toContain("exec-secret");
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
  const sprites = makeSprites({ prefix: "sbx-", token: Redacted.make("fixture-sbx") });
  expect(await Effect.runPromise(sprites.create("sbx-worker", ["sandbox"]))).toMatchObject({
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

it("opens exec with a fetch upgrade, receives binary output, and closes with its Effect scope", async () => {
  const pair = new WebSocketPair();
  pair[1].accept();
  let outgoing: Request | undefined;
  const credential = { prefix: "sbx-", token: Redacted.make("exec-fixture") } as const;

  const socket = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const ws = yield* openSpriteExec(
          credential,
          "sbx-one",
          ["printf", "hello & world"],
          async (input, init) => {
            outgoing = new Request(input, init);

            return new Response(null, { status: 101, webSocket: pair[0] });
          },
        );

        const data = yield* Effect.promise(
          () =>
            new Promise<ArrayBuffer>((resolve) => {
              ws.addEventListener("message", (event) => resolve(event.data));
              pair[1].send(new Uint8Array([1, 104, 105]));
            }),
        );

        expect([...new Uint8Array(data)]).toEqual([1, 104, 105]);

        return ws;
      }),
    ),
  );

  expect(socket.readyState).not.toBe(WebSocket.OPEN);
  expect(outgoing!.headers.get("Authorization")).toBe("Bearer exec-fixture");
  expect(outgoing!.headers.get("Upgrade")).toBe("websocket");
  expect(new URL(outgoing!.url).searchParams.getAll("cmd")).toEqual(["printf", "hello & world"]);
  pair[1].close();
});
