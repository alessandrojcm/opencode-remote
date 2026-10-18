import { Rpc, ProjectArgument } from "@remote-opencode/contracts";
import { Effect, Redacted, Result, Schema } from "effect";
import { expect, it } from "vite-plus/test";
import { makeBrainRpc } from "../src/brain-rpc.ts";

const Probe = Rpc.define({
  id: "foundation-probe",
  methods: {
    inspect: { input: ProjectArgument, output: Schema.Struct({ ready: Schema.Boolean }) },
  },
  events: {},
});

it("rejects malformed calls locally and malformed/upstream results without retaining secrets", async () => {
  let calls = 0;

  const connection = {
    origin: "https://brain-fixture.sprites.app",
    token: Redacted.make("secret-token"),
    password: Redacted.make("secret-password"),
  };

  const rpc = makeBrainRpc({
    ...connection,
    fetch: async () => {
      calls++;

      return Response.json({ output: { ready: "not-a-boolean" }, secret: "secret-password" });
    },
  })(Probe);

  expect(
    Result.isFailure(await Effect.runPromise(Effect.result(rpc.inspect({ project: "" })))),
  ).toBe(true);
  expect(calls).toBe(0);
  const invalid = await Effect.runPromise(Effect.result(rpc.inspect({ project: "one" })));
  expect(Result.getFailure(invalid)).toMatchObject({ value: { reason: "output" } });
  expect(JSON.stringify(invalid)).not.toContain("secret-password");

  for (const status of [302, 401, 403, 500]) {
    const failed = makeBrainRpc({
      ...connection,
      fetch: async () => new Response("secret-token secret-password", { status }),
    })(Probe);

    const result = await Effect.runPromise(Effect.result(failed.inspect({ project: "one" })));
    expect(Result.isFailure(result)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/secret-token|secret-password|auth_token/);
  }
});

it("authenticates private Brain RPC at /srv/brain with an explicit Project argument", async () => {
  const calls: Request[] = [];

  const rpc = makeBrainRpc({
    origin: "https://brain-fixture.sprites.app",
    token: Redacted.make("restricted-brain-fixture"),
    password: Redacted.make("opencode-fixture"),
    fetch: async (input, init) => {
      calls.push(new Request(input, init));

      return Response.json({ output: { ready: true } });
    },
  });

  expect(await Effect.runPromise(rpc(Probe).inspect({ project: "project-one" }))).toEqual({
    ready: true,
  });
  const call = calls[0]!;
  const url = new URL(call.url);
  expect(url.pathname).toBe("/api/rpc/foundation-probe/inspect");
  expect(url.searchParams.get("location[directory]")).toBe("/srv/brain");
  expect(atob(url.searchParams.get("auth_token")!)).toBe("opencode:opencode-fixture");
  expect(call.headers.get("Authorization")).toBe("Bearer restricted-brain-fixture");
  expect(call.redirect).toBe("manual");
  expect(await call.json()).toEqual({ input: { project: "project-one" } });
});
