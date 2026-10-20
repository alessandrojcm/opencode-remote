import { Effect, Layer, Redacted, Result } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  Sprites,
  SpritesSdk,
  type ExecResult,
  type SpriteInfo,
  type SpritesInterface,
  type SpritesSdkTestOptions,
} from "../src/index.ts";

type Prefix = "brain-" | "sbx-";

/** How a contract run builds the platform under `Sprites`. */
interface Platform {
  readonly name: string;
  readonly sdk: (options: SpritesSdkTestOptions) => Layer.Layer<SpritesSdk>;
  /** False where exec needs the network (the SDK's WebSocket); the live smoke covers it. */
  readonly exec: boolean;
}

/** An offline Sprites REST API behind `globalThis.fetch`, as `@fly/sprites` calls it. */
function fakeApi(seed: Iterable<SpriteInfo> = []) {
  const sprites = new Map([...seed].map((info) => [info.name, info]));
  const requests: Request[] = [];

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());

    const url = new URL(request.url);
    const name = decodeURIComponent(url.pathname.replace(/^\/v1\/sprites\/?/, ""));

    if (request.method === "GET" && !name) {
      const prefix = url.searchParams.get("prefix") ?? "";

      return Response.json({
        sprites: [...sprites.values()].filter((info) => info.name.startsWith(prefix)),
        has_more: false,
      });
    }

    if (request.method === "POST" && !name) {
      // SAFETY: the fake API only receives bodies the production SDK serialises for create.
      const body = (await request.json()) as { name: string; labels: string[] };

      if (sprites.has(body.name)) return new Response("exists", { status: 409 });

      const info = { id: `api-${body.name}`, name: body.name, status: "cold", labels: body.labels };
      sprites.set(body.name, info);

      return Response.json(info, { status: 201 });
    }

    const info = sprites.get(name);

    if (!info) return new Response("not found", { status: 404 });

    if (request.method === "DELETE") {
      sprites.delete(name);

      return new Response(null, { status: 204 });
    }

    return Response.json(info);
  });

  return requests;
}

const platforms: readonly Platform[] = [
  { name: "SpritesSdk.layerTest", sdk: (options) => SpritesSdk.layerTest(options), exec: true },
  {
    name: "SpritesSdk.layer over an offline REST API",
    sdk: (options) => {
      fakeApi(options.sprites);

      return SpritesSdk.layer(Redacted.make("fixture"));
    },
    exec: false,
  },
];

/** Counts every call that reaches the platform. */
function counted(base: Layer.Layer<SpritesSdk>) {
  const counter = { calls: 0 };

  const layer = Layer.effect(
    SpritesSdk,
    Effect.gen(function* () {
      const sdk = yield* SpritesSdk;

      const count = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.suspend(() => {
          counter.calls++;

          return effect;
        });

      return SpritesSdk.of({
        get: (name) => count(sdk.get(name)),
        create: (name, labels) => count(sdk.create(name, labels)),
        destroy: (name) => count(sdk.destroy(name)),
        list: (prefix) => count(sdk.list(prefix)),
        exec: (name, argv) => count(sdk.exec(name, argv)),
      });
    }),
  ).pipe(Layer.provide(base));

  return { layer, counter };
}

function sprites(prefix: Prefix, sdk: Layer.Layer<SpritesSdk>) {
  return Sprites.layerWithSdk({ prefix }).pipe(Layer.provide(sdk));
}

function run<A, E>(
  layer: Layer.Layer<Sprites>,
  use: (service: SpritesInterface) => Effect.Effect<A, E>,
) {
  return Effect.runPromise(
    Effect.result(
      Effect.gen(function* () {
        const service = yield* Sprites;

        return yield* use(service);
      }).pipe(Effect.provide(layer)),
    ),
  );
}

function value<A, E>(result: Result.Result<A, E>) {
  if (Result.isFailure(result)) throw new Error(`Unexpected failure: ${JSON.stringify(result)}`);

  return result.success;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const exitSeven: ExecResult = { stdout: "hello\n", stderr: "failure\n", exitCode: 7 };

describe.each(platforms)("restricted Sprites over $name", (platform) => {
  it("creates, inspects, lists and destroys private labelled Sprites as data only", async () => {
    const layer = sprites("sbx-", platform.sdk({}));

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          const created = yield* service.create("sbx-new", ["sandbox"]);
          const fetched = yield* service.get("sbx-new");
          const listed = yield* service.list();
          yield* service.destroy("sbx-new");
          const gone = yield* Effect.result(service.get("sbx-new"));

          return { created, fetched, listed, gone };
        }),
      ),
    );

    for (const info of [result.created, result.fetched, ...result.listed]) {
      expect(info).toMatchObject({ name: "sbx-new", labels: ["sandbox"] });
      expect(
        Object.keys(info).every((key) => ["id", "name", "status", "labels", "url"].includes(key)),
      ).toBe(true);
    }

    expect(result.listed).toHaveLength(1);
    expect(Result.getFailure(result.gone)).toMatchObject({ value: { reason: "upstream" } });
  });

  it.each(["sbx-", "brain-"] as const)(
    "enforces %s on every named operation before reaching the platform",
    async (prefix) => {
      const forbidden = prefix === "sbx-" ? "brain-one" : "sbx-one";

      const { layer, counter } = counted(
        platform.sdk({ sprites: [{ name: forbidden, labels: [] }], exec: () => exitSeven }),
      );

      const service = sprites(prefix, layer);

      for (const operation of [
        (s: SpritesInterface) => s.get(forbidden),
        (s: SpritesInterface) => s.create(forbidden, []),
        (s: SpritesInterface) => s.destroy(forbidden),
        (s: SpritesInterface) => s.exec(forbidden, ["true"]),
      ]) {
        expect(Result.getFailure(await run(service, operation))).toMatchObject({
          value: { reason: "prefix" },
        });
      }

      expect(counter.calls).toBe(0);
    },
  );

  it("lists only its own prefix", async () => {
    const sdk = platform.sdk({
      sprites: [
        { id: "one", name: "sbx-one", status: "warm", labels: [] },
        { id: "two", name: "brain-two", status: "warm", labels: [] },
      ],
    });

    expect(value(await run(sprites("sbx-", sdk), (service) => service.list()))).toEqual([
      { id: "one", name: "sbx-one", status: "warm", labels: [] },
    ]);
  });

  it("rejects empty and NUL-bearing commands before reaching the platform", async () => {
    const { layer, counter } = counted(
      platform.sdk({ sprites: [{ name: "sbx-one", labels: [] }], exec: () => exitSeven }),
    );

    for (const argv of [[], ["bad\0command"]]) {
      expect(
        Result.getFailure(
          await run(sprites("sbx-", layer), (service) => service.exec("sbx-one", argv)),
        ),
      ).toMatchObject({ value: { reason: "invalid" } });
    }

    expect(counter.calls).toBe(0);
  });

  it.runIf(platform.exec)("returns nonzero exits and binary output as results", async () => {
    const stdout = Buffer.from("hello");

    const layer = sprites(
      "sbx-",
      platform.sdk({
        sprites: [{ name: "sbx-one", labels: [] }],
        exec: (_, argv) =>
          argv[0] === "sh" ? exitSeven : { stdout, stderr: Buffer.alloc(0), exitCode: 0 },
      }),
    );

    expect(
      value(await run(layer, (service) => service.exec("sbx-one", ["sh", "-c", "exit 7"]))),
    ).toEqual(exitSeven);
    expect(value(await run(layer, (service) => service.exec("sbx-one", ["true"]))).stdout).toBe(
      stdout,
    );
    expect(
      Result.getFailure(await run(layer, (service) => service.exec("sbx-missing", ["true"]))),
    ).toMatchObject({ value: { reason: "upstream" } });
  });
});

describe("SpritesSdk.layer against an offline REST API", () => {
  const production = (prefix: Prefix, token = "fixture") =>
    Sprites.layer({ prefix, token: Redacted.make(token) });

  it("creates with private access and the restricted Bearer token", async () => {
    const requests = fakeApi();

    value(
      await run(production("sbx-", "fixture-sbx"), (service) =>
        service.create("sbx-new", ["sandbox"]),
      ),
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers.get("Authorization")).toBe("Bearer fixture-sbx");
    expect(await requests[0]!.json()).toEqual({
      name: "sbx-new",
      url_settings: { auth: "sprite", private_access: "admins" },
      labels: ["sandbox"],
    });
  });

  it("rejects a Sprite whose name differs from the one asked for", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ name: "brain-other", labels: [] }));

    expect(
      Result.getFailure(await run(production("brain-"), (service) => service.get("brain-one"))),
    ).toMatchObject({
      value: { reason: "invalid" },
    });
  });

  it("rejects list results outside its prefix", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ sprites: [{ id: "one", name: "sbx-one", status: "warm", labels: [] }] }),
    );

    expect(
      Result.getFailure(await run(production("brain-"), (service) => service.list())),
    ).toMatchObject({
      value: { reason: "prefix" },
    });
  });

  it("never includes upstream messages or credentials in errors", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("Bearer secret-fixture");
    });

    const result = await run(production("brain-", "secret-fixture"), (service) =>
      service.get("brain-one"),
    );

    expect(Result.getFailure(result)).toMatchObject({ value: { reason: "upstream" } });
    expect(JSON.stringify(result)).not.toContain("secret-fixture");
  });
});
