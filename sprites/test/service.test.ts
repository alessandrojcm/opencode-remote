import { Effect, Redacted, Result } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeSprites, type SpritesSdk } from "../src/index.ts";

function testSdk(overrides: Partial<SpritesSdk>): SpritesSdk {
  const unsupported = async () => {
    throw new Error("Unconfigured test transport operation");
  };

  return {
    get: unsupported,
    create: unsupported,
    destroy: unsupported,
    list: unsupported,
    exec: unsupported,
    ...overrides,
  };
}

describe("restricted Sprites service", () => {
  it("accepts SDK-optional metadata and binary exec output without revalidation", async () => {
    const stdout = Buffer.from("hello");
    const stderr = Buffer.alloc(0);
    const info = { name: "sbx-one", labels: [], client: { token: "secret-fixture" } };

    const service = makeSprites({
      prefix: "sbx-",
      token: Redacted.make("fixture"),
      sdk: testSdk({
        get: async () => info,
        list: async () => [info],
        exec: async () => ({ stdout, stderr, exitCode: 0 }),
      }),
    });

    expect(await Effect.runPromise(service.get("sbx-one"))).toEqual({
      name: "sbx-one",
      labels: [],
    });
    expect(await Effect.runPromise(service.list())).toEqual([{ name: "sbx-one", labels: [] }]);
    const result = await Effect.runPromise(service.exec("sbx-one", ["true"]));
    expect(result.stdout).toBe(stdout);
    expect(result.stderr).toBe(stderr);
  });

  it.each(["sbx-", "brain-"] as const)(
    "enforces %s on every named operation before transport",
    async (prefix) => {
      let calls = 0;

      const transport = async () => {
        calls++;
        throw new Error("Unexpected transport");
      };

      const service = makeSprites({
        prefix,
        token: Redacted.make("fixture"),
        sdk: {
          get: transport,
          create: transport,
          destroy: transport,
          list: transport,
          exec: transport,
        },
      });

      const forbidden = prefix === "sbx-" ? "brain-one" : "sbx-one";

      for (const operation of [
        service.get(forbidden),
        service.create(forbidden, []),
        service.destroy(forbidden),
        service.exec(forbidden, ["true"]),
      ]) {
        const result = await Effect.runPromise(Effect.result(operation));
        expect(Result.getFailure(result)).toMatchObject({ value: { reason: "prefix" } });
      }

      expect(calls).toBe(0);
    },
  );

  it("lists only its prefix and returns command exit results without an SDK handle", async () => {
    const service = makeSprites({
      prefix: "sbx-",
      token: Redacted.make("fixture"),
      sdk: testSdk({
        list: async (prefix) => [{ id: "one", name: `${prefix}one`, status: "warm", labels: [] }],
        exec: async () => ({ stdout: "hello\n", stderr: "failure\n", exitCode: 7 }),
      }),
    });

    expect(await Effect.runPromise(service.list())).toEqual([
      { id: "one", name: "sbx-one", status: "warm", labels: [] },
    ]);
    expect(await Effect.runPromise(service.exec("sbx-one", ["sh", "-c", "exit 7"]))).toEqual({
      stdout: "hello\n",
      stderr: "failure\n",
      exitCode: 7,
    });

    const crossPrefix = makeSprites({
      prefix: "brain-",
      token: Redacted.make("fixture"),
      sdk: testSdk({
        list: async () => [{ id: "one", name: "sbx-one", status: "warm", labels: [] }],
      }),
    });

    expect(Result.isFailure(await Effect.runPromise(Effect.result(crossPrefix.list())))).toBe(true);
  });
  it("rejects mismatched Sprite names and never includes upstream credentials in errors", async () => {
    const credential = { prefix: "brain-", token: Redacted.make("secret-fixture") } as const;

    const mismatched = makeSprites({
      ...credential,
      sdk: testSdk({ get: async () => ({ name: "brain-other", labels: [] }) }),
    });

    const invalid = await Effect.runPromise(Effect.result(mismatched.get("brain-one")));
    expect(Result.getFailure(invalid)).toMatchObject({ value: { reason: "invalid" } });

    const failed = makeSprites({
      ...credential,
      sdk: testSdk({
        get: async () => {
          throw new Error("Bearer secret-fixture");
        },
      }),
    });

    const result = await Effect.runPromise(Effect.result(failed.get("brain-one")));
    expect(Result.getFailure(result)).toMatchObject({ value: { reason: "upstream" } });
    expect(JSON.stringify(result)).not.toContain("secret-fixture");
  });

  it("creates private labelled Sprites and does not return SDK credentials", async () => {
    const operations: string[] = [];

    const service = makeSprites({
      prefix: "sbx-",
      token: Redacted.make("secret-fixture"),
      sdk: testSdk({
        create: async (name, labels) => {
          operations.push(`${name}:${labels.join(",")}`);

          return {
            id: "new-1",
            name,
            status: "cold",
            labels: [...labels],
            token: "secret-fixture",
          };
        },
        destroy: async (name) => {
          operations.push(`destroy:${name}`);
        },
      }),
    });

    expect(await Effect.runPromise(service.create("sbx-new", ["sandbox"]))).toEqual({
      id: "new-1",
      name: "sbx-new",
      status: "cold",
      labels: ["sandbox"],
    });
    await Effect.runPromise(service.destroy("sbx-new"));
    expect(operations).toEqual(["sbx-new:sandbox", "destroy:sbx-new"]);
    expect(
      Result.isFailure(await Effect.runPromise(Effect.result(service.create("brain-new", [])))),
    ).toBe(true);
  });
  it("keeps Sandbox credentials away from Brain names before transport", async () => {
    let calls = 0;

    const service = makeSprites({
      prefix: "sbx-",
      token: Redacted.make("restricted-fixture"),
      sdk: testSdk({
        get: async () => {
          calls++;

          return { id: "sprite-1", name: "sbx-one", status: "cold", labels: [] };
        },
      }),
    });

    const result = await Effect.runPromise(Effect.result(service.get("brain-one")));
    expect(Result.getFailure(result)).toMatchObject({ value: { reason: "prefix" } });
    expect(calls).toBe(0);
    expect(await Effect.runPromise(service.get("sbx-one"))).toMatchObject({ name: "sbx-one" });
  });
});
