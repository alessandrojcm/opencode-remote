// Tests run Effects at the Vitest boundary (`Effect.runPromise`), and the fake `fetch`es implement
// fetch's Promise contract (decoding synchronously, since a throw fails the test); both are
// outside the Effect architecture rules' scope.
import { Rpc, ProjectArgument } from "@remote-opencode/contracts";
import { Effect, Layer, Redacted, Result, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vite-plus/test";
import { BrainRpc, BrainRpcError, type BrainConnection } from "../src/brain-rpc.ts";

const Probe = Rpc.define({
  id: "foundation-probe",
  methods: {
    inspect: { input: ProjectArgument, output: Schema.Struct({ ready: Schema.Boolean }) },
  },
  events: {},
});

const connection: BrainConnection = {
  origin: "https://brain-fixture.sprites.app",
  token: Redacted.make("secret-token"),
  password: Redacted.make("secret-password"),
};

/** What the fake Brain answers: an encoded output, or an upstream failure that echoes credentials. */
type Answer = { readonly output: unknown } | "fail";

interface Implementation {
  readonly name: string;
  /** A BrainRpc Layer whose Brain answers every call with `answer`, recording received inputs. */
  readonly brain: (answer: Answer) => {
    readonly layer: Layer.Layer<BrainRpc>;
    readonly inputs: Array<unknown>;
  };
}

const RpcBody = Schema.Struct({ input: Schema.Unknown });

/** Production Layer, with the platform `fetch` replaced by a fake Brain. */
const withFetch = (connection: BrainConnection, fetch: typeof globalThis.fetch) =>
  BrainRpc.layer(connection).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));

const http: Implementation = {
  name: "layer (fetch)",
  brain: (answer) => {
    const inputs: Array<unknown> = [];

    const layer = withFetch(connection, async (input, init) => {
      const body = Schema.decodeUnknownSync(RpcBody)(await new Request(input, init).json());
      inputs.push(body.input);

      return answer === "fail"
        ? new Response("secret-token secret-password", { status: 500 })
        : Response.json({ ...answer, secret: "secret-password" });
    });

    return { layer, inputs };
  },
};

const memory: Implementation = {
  name: "layerTest",
  brain: (answer) => {
    const inputs: Array<unknown> = [];

    const layer = BrainRpc.layerTest({
      "foundation-probe": {
        inspect: (input) =>
          Effect.suspend(() => {
            inputs.push(input);

            return answer === "fail"
              ? Effect.fail(new BrainRpcError({ reason: "upstream" }))
              : Effect.succeed(answer.output);
          }),
      },
    });

    return { layer, inputs };
  },
};

const inspect = (project: string, layer: Layer.Layer<BrainRpc>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const brain = yield* BrainRpc;

      return yield* brain.client(Probe).inspect({ project });
    }).pipe(Effect.result, Effect.provide(layer)),
  );

for (const implementation of [http, memory]) {
  describe(`BrainRpc contract: ${implementation.name}`, () => {
    it("sends the encoded input and decodes the output", async () => {
      const { layer, inputs } = implementation.brain({ output: { ready: true } });

      expect(Result.getOrThrow(await inspect("project-one", layer))).toEqual({ ready: true });
      expect(inputs).toEqual([{ project: "project-one" }]);
    });

    it("rejects malformed input before reaching the Brain", async () => {
      const { layer, inputs } = implementation.brain({ output: { ready: true } });

      expect(Result.getFailure(await inspect("", layer))).toMatchObject({
        value: { reason: "input" },
      });
      expect(inputs).toEqual([]);
    });

    it("rejects malformed output without retaining it", async () => {
      const { layer } = implementation.brain({ output: { ready: "not-a-boolean" } });
      const result = await inspect("one", layer);

      expect(Result.getFailure(result)).toMatchObject({ value: { reason: "output" } });
      expect(JSON.stringify(result)).not.toContain("secret-password");
    });

    it("reports upstream failures without retaining secrets", async () => {
      const { layer } = implementation.brain("fail");
      const result = await inspect("one", layer);

      expect(Result.getFailure(result)).toMatchObject({ value: { reason: "upstream" } });
      expect(JSON.stringify(result)).not.toMatch(/secret-token|secret-password|auth_token/);
    });
  });
}

describe("BrainRpc.layer", () => {
  it("authenticates private Brain RPC at /srv/brain with an explicit Project argument", async () => {
    const calls: Request[] = [];

    const layer = withFetch(
      {
        origin: "https://brain-fixture.sprites.app",
        token: Redacted.make("restricted-brain-fixture"),
        password: Redacted.make("opencode-fixture"),
      },
      async (input, init) => {
        calls.push(new Request(input, init));

        return Response.json({ output: { ready: true } });
      },
    );

    expect(Result.getOrThrow(await inspect("project-one", layer))).toEqual({ ready: true });
    const call = calls[0]!;
    const url = new URL(call.url);
    expect(url.pathname).toBe("/api/rpc/foundation-probe/inspect");
    expect(url.searchParams.get("location[directory]")).toBe("/srv/brain");
    expect(atob(url.searchParams.get("auth_token")!)).toBe("opencode:opencode-fixture");
    expect(call.headers.get("Authorization")).toBe("Bearer restricted-brain-fixture");
    expect(call.redirect).toBe("manual");
    expect(await call.json()).toEqual({ input: { project: "project-one" } });
  });

  it("treats redirects and auth failures as upstream failures without retaining secrets", async () => {
    for (const status of [302, 401, 403]) {
      const layer = withFetch(
        connection,
        async () => new Response("secret-token secret-password", { status }),
      );

      const result = await inspect("one", layer);

      expect(Result.getFailure(result)).toMatchObject({ value: { reason: "upstream" } });
      expect(JSON.stringify(result)).not.toMatch(/secret-token|secret-password|auth_token/);
    }
  });

  it("refuses an origin that is not a private Sprite URL before calling it", async () => {
    let calls = 0;

    for (const origin of [
      "http://brain-fixture.sprites.app",
      "https://brain.example.com",
      "https://user:pass@brain-fixture.sprites.app",
      "https://brain-fixture.sprites.app/path",
      "not a url",
    ]) {
      const layer = withFetch({ ...connection, origin }, async () => {
        calls++;

        return Response.json({ output: { ready: true } });
      });

      expect(Result.getFailure(await inspect("one", layer))).toMatchObject({
        value: { reason: "configuration" },
      });
    }

    expect(calls).toBe(0);
  });
});
