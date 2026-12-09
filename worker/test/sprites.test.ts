// Tests run Effects at the Vitest boundary (`Effect.runPromise`), and the fake `fetch`es implement
// fetch's Promise contract; both are outside the Effect architecture rules' scope.
import { ExecSocket, Sprites, type ExecCall, type ExecResponder } from "@remote-opencode/sprites";
import { Effect, Layer, Redacted, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vite-plus/test";
import { EXEC_TOKEN, execContract, execThrough } from "../../sprites/test/exec-contract.ts";
import { spriteResponse } from "../../sprites/test/fake-sprites-api.ts";

/** `ExecSocket.layerFetch` with the platform `fetch` replaced. */
const withFetch = (fetch: typeof globalThis.fetch) =>
  ExecSocket.layerFetch.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));

const callOf = (url: URL): ExecCall => {
  const [first, ...rest] = url.searchParams.getAll("cmd");

  return { name: decodeURIComponent(url.pathname.split("/")[3]!), command: [first!, ...rest] };
};

/**
 * A Sprite behind a real workerd socket pair: it collects stdin frames until end-of-stdin, then
 * answers with `respond`'s output and exit frames, or closes without one.
 */
const upgradeTo = (respond: ExecResponder) =>
  withFetch(async (input) => {
    const call = callOf(new URL(input instanceof Request ? input.url : input));
    const pair = new WebSocketPair();
    const remote = pair[1];
    const stdin: Uint8Array[] = [];
    const encoder = new TextEncoder();

    // Binary frames arrive as Blobs at this compatibility date unless asked for ArrayBuffers.
    remote.binaryType = "arraybuffer";
    remote.accept();
    remote.addEventListener("message", (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;

      const frame = new Uint8Array(event.data);

      if (frame[0] === 0) stdin.push(frame.slice(1));

      if (frame[0] !== 4) return;

      const reply = respond({ ...call, stdin: new Uint8Array(stdin.flatMap((each) => [...each])) });

      if (!reply) return remote.close(1011, "dropped");

      remote.send(JSON.stringify({ type: "session_info", tty: false }));

      for (const [stream, text] of [
        [1, reply.stdout],
        [2, reply.stderr],
      ] as const)
        if (text) remote.send(new Uint8Array([stream, ...encoder.encode(text)]));

      remote.send(new Uint8Array([3, reply.exitCode ?? 0]));
      remote.close(1000, "exited");
    });

    return new Response(null, { status: 101, webSocket: pair[0] });
  });

execContract("layerFetch", upgradeTo);

describe("ExecSocket.layerFetch", () => {
  it("upgrades with the Bearer token, without following redirects", async () => {
    let outgoing: Request | undefined;

    const sockets = withFetch(async (input, init) => {
      outgoing = new Request(input, init);

      return new Response(null, { status: 101, webSocket: pairedSprite() });
    });

    expect(Result.isSuccess(await execThrough(sockets, ["printf", "hello & world"]))).toBe(true);

    const url = new URL(outgoing!.url);
    expect(url.origin + url.pathname).toBe("https://api.sprites.dev/v1/sprites/sbx-one/exec");
    expect(url.searchParams.getAll("cmd")).toEqual(["printf", "hello & world"]);
    expect(url.searchParams.get("path")).toBe("printf");
    expect(url.searchParams.get("stdin")).toBe("true");
    expect(outgoing!.headers.get("Authorization")).toBe(`Bearer ${EXEC_TOKEN}`);
    expect(outgoing!.headers.get("Upgrade")).toBe("websocket");
    expect(outgoing!.redirect).toBe("manual");
  });

  it("treats a refused or failed upgrade as upstream failure without its body", async () => {
    for (const answer of [200, 302, 401, 403, "throw"] as const) {
      const sockets = withFetch(async () => {
        if (answer === "throw") throw new Error(`Bearer ${EXEC_TOKEN}`);

        return new Response(`Bearer ${EXEC_TOKEN}`, { status: answer });
      });

      const failed = await execThrough(sockets, ["true"]);

      expect(Result.getFailure(failed)).toMatchObject({ value: { reason: "upstream" } });
      expect(JSON.stringify(failed)).not.toContain(EXEC_TOKEN);
    }
  });
});

/** The client's end of a socket whose Sprite exits 0 at end-of-stdin. */
function pairedSprite() {
  const pair = new WebSocketPair();
  pair[1].binaryType = "arraybuffer";
  pair[1].accept();
  pair[1].addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer && new Uint8Array(event.data)[0] === 4) {
      pair[1].send(new Uint8Array([3, 0]));
      pair[1].close(1000, "exited");
    }
  });

  return pair[0];
}

it("runs the generated client in workerd with the Bearer token and private creation", async () => {
  const calls: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push(new Request(input, init));

    return Response.json(
      spriteResponse({ id: "sprite-1", name: "sbx-worker", status: "cold", labels: ["sandbox"] }),
      { status: 201 },
    );
  };

  const created = Effect.gen(function* () {
    const sprites = yield* Sprites;

    return yield* sprites.create("sbx-worker", ["sandbox"]);
  }).pipe(
    Effect.provide(
      Sprites.layer({ prefix: "sbx-", token: Redacted.make("fixture-sbx") }).pipe(
        Layer.provide(withFetch(fetch)),
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
      ),
    ),
  );

  expect(await Effect.runPromise(created)).toMatchObject({ name: "sbx-worker" });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.headers.get("Authorization")).toBe("Bearer fixture-sbx");
  expect(await calls[0]!.json()).toEqual({
    name: "sbx-worker",
    url_settings: { auth: "sprite", private_access: "admins" },
    labels: ["sandbox"],
  });
});
