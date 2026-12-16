import { Effect, Layer, Redacted, Ref, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  ExecSocket,
  Sprites,
  SpritesError,
  SpritesSdk,
  type ExecResult,
  type SpriteInfo,
  type SpritesInterface,
  type SpritesSdkTestOptions,
  SPRITES_API_VERSION,
} from "../src/index.ts";
import { fakeSpritesApi, spriteList, spriteResponse } from "./fake-sprites-api.ts";

type Prefix = "brain-" | "sbx-";

/** How a contract run builds the platform under `Sprites`. */
interface Platform {
  readonly name: string;
  readonly sdk: (options: SpritesSdkTestOptions) => Layer.Layer<SpritesSdk>;
}

/**
 * An offline Sprites API: the generated client sends through `FetchHttpClient.Fetch` (provided
 * by `run`, delegating to the global this stubs).
 */
function fakeApi(seed: Iterable<SpriteInfo> = []) {
  const api = fakeSpritesApi(seed);

  vi.stubGlobal("fetch", api.fetch);

  return api.requests;
}

const globalFetch = Layer.succeed(FetchHttpClient.Fetch, (input, init) =>
  globalThis.fetch(input, init),
);

/** In-memory exec sessions for the seeded Sprites, answered by `options.exec`. */
function execSessions(options: SpritesSdkTestOptions) {
  const names = new Set([...(options.sprites ?? [])].map((info) => info.name));

  return ExecSocket.layerTest(({ name, command }) =>
    names.has(name) && options.exec ? options.exec(name, command) : undefined,
  );
}

const platforms: readonly Platform[] = [
  { name: "SpritesSdk.layerTest", sdk: (options) => SpritesSdk.layerTest(options) },
  {
    name: "SpritesSdk.layer over an offline REST API and in-memory exec sessions",
    sdk: (options) => {
      fakeApi(options.sprites);

      return SpritesSdk.layer(Redacted.make("fixture")).pipe(Layer.provide(execSessions(options)));
    },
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
        setLabels: (name, labels) => count(sdk.setLabels(name, labels)),
        start: (name) => count(sdk.start(name)),
        stop: (name) => count(sdk.stop(name)),
        keepAwake: (name, duration) => count(sdk.keepAwake(name, duration)),
        getKeepAwake: (name) => count(sdk.getKeepAwake(name)),
        releaseKeepAwake: (name) => count(sdk.releaseKeepAwake(name)),
        putService: (name, service, definition) => count(sdk.putService(name, service, definition)),
        getService: (name, service) => count(sdk.getService(name, service)),
        checkpoint: (name, id, comment) => count(sdk.checkpoint(name, id, comment)),
        listCheckpoints: (name) => count(sdk.listCheckpoints(name)),
        deleteCheckpoint: (name, id) => count(sdk.deleteCheckpoint(name, id)),
        fork: (name, checkpoint, newName) => count(sdk.fork(name, checkpoint, newName)),
        mintToken: (mint) => count(sdk.mintToken(mint)),
        revokeToken: (token) => count(sdk.revokeToken(token)),
        tokenSelf: () => count(sdk.tokenSelf()),
        createGrant: (grant) => count(sdk.createGrant(grant)),
        listGrants: (scope) => count(sdk.listGrants(scope)),
        deleteGrant: (grant) => count(sdk.deleteGrant(grant)),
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
      }).pipe(Effect.provide(Layer.provide(layer, globalFetch))),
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
        (s: SpritesInterface) => s.setLabels(forbidden, ["x"]),
        (s: SpritesInterface) => s.start(forbidden),
        (s: SpritesInterface) => s.stop(forbidden),
        (s: SpritesInterface) => s.keepAwake(forbidden, "1 minute"),
        (s: SpritesInterface) => s.getKeepAwake(forbidden),
        (s: SpritesInterface) => s.releaseKeepAwake(forbidden),
        (s: SpritesInterface) => s.putService(forbidden, "sshd", {}),
        (s: SpritesInterface) => s.getService(forbidden, "sshd"),
        (s: SpritesInterface) => s.checkpoint(forbidden, "v1"),
        (s: SpritesInterface) => s.fork(forbidden, "v1", `${prefix}fork`),
        (s: SpritesInterface) => s.fork(`${prefix}one`, "v1", forbidden),
        (s: SpritesInterface) =>
          s.createGrant({
            scope: "cluster",
            cluster: "default",
            id: "g",
            service: "sshd",
            source: `${prefix}one`,
            target: forbidden,
          }),
        (s: SpritesInterface) => s.mintToken({ ttl: "1 hour" }),
        (s: SpritesInterface) => s.mintToken({ ttl: "1 hour", namePrefix: forbidden }),
        (s: SpritesInterface) =>
          s.mintToken({ ttl: "1 hour", sprites: new Map([[forbidden, ["read"]]]) }),
        (s: SpritesInterface) =>
          s.mintToken({ ttl: "1 hour", sprites: new Map([["*", ["read"]]]) }),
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

  it("returns nonzero exits as results", async () => {
    const stdout = "héllo ✓";

    const layer = sprites(
      "sbx-",
      platform.sdk({
        sprites: [{ name: "sbx-one", labels: [] }],
        exec: (_, argv) => (argv[0] === "sh" ? exitSeven : { stdout, stderr: "", exitCode: 0 }),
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
  it("holds, reads and releases a keep-awake lease", async () => {
    const layer = sprites("sbx-", platform.sdk({ sprites: [{ name: "sbx-one", labels: [] }] }));
    const before = Date.now();

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          const held = yield* service.keepAwake("sbx-one", "2 minutes");
          const read = yield* service.getKeepAwake("sbx-one");
          const released = yield* service.releaseKeepAwake("sbx-one");
          const tooLong = yield* Effect.result(service.keepAwake("sbx-one", "2 hours"));

          return { held, read, released, tooLong };
        }),
      ),
    );

    expect(result.held.until).toBeGreaterThanOrEqual(before + 120_000);
    expect(result.read.until).toBe(result.held.until);
    expect(result.held.maxMs).toBe(3_600_000);
    expect(result.released.until).toBeNull();
    expect(Result.getFailure(result.tooLong)).toMatchObject({
      value: { reason: "upstream", code: "invalid_keep_awake_duration" },
    });
  });

  it("replaces labels and starts and stops Sprites", async () => {
    const layer = sprites(
      "sbx-",
      platform.sdk({ sprites: [{ name: "sbx-one", labels: ["old", "keep"] }] }),
    );

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          yield* service.setLabels("sbx-one", ["keep", "sandbox"]);
          yield* service.start("sbx-one");
          yield* service.stop("sbx-one");
          const missing = yield* Effect.result(service.start("sbx-missing"));

          return { info: yield* service.get("sbx-one"), missing };
        }),
      ),
    );

    expect([...result.info.labels].sort()).toEqual(["keep", "sandbox"]);
    expect(Result.getFailure(result.missing)).toMatchObject({
      value: { reason: "upstream", code: "not_found" },
    });
  });

  it("creates and reads a service", async () => {
    const layer = sprites("sbx-", platform.sdk({ sprites: [{ name: "sbx-one", labels: [] }] }));

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          yield* service.putService("sbx-one", "sshd", {
            endpoint: { port: 2222, protocol: "tcp" },
            process: { argv: ["/usr/sbin/sshd", "-D"] },
          });

          return {
            info: yield* service.getService("sbx-one", "sshd"),
            missing: yield* Effect.result(service.getService("sbx-one", "other")),
          };
        }),
      ),
    );

    expect(result.info).toEqual({
      name: "sshd",
      running: true,
      exposure: "internal",
      internalUrl: "tcp://sshd--sbx-one--default.sprite.internal:2222",
      endpoint: { port: 2222, protocol: "tcp" },
    });
    expect(Result.getFailure(result.missing)).toMatchObject({ value: { reason: "upstream" } });
  });

  it("checkpoints and forks, counting the fork as a creation", async () => {
    const layer = sprites("sbx-", platform.sdk({}));

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          yield* service.create("sbx-template", ["template"]);
          yield* service.checkpoint("sbx-template", "golden", "template");
          const again = yield* Effect.result(service.checkpoint("sbx-template", "golden"));
          const fork = yield* service.fork("sbx-template", "golden", "sbx-fork");
          const unknown = yield* Effect.result(service.fork("sbx-template", "nope", "sbx-x"));
          yield* service.checkpoint("sbx-template", "second");
          const listed = yield* service.listCheckpoints("sbx-template");
          yield* service.deleteCheckpoint("sbx-template", "golden");
          const remaining = yield* service.listCheckpoints("sbx-template");
          const missing = yield* Effect.result(service.deleteCheckpoint("sbx-template", "golden"));

          return {
            again,
            fork,
            unknown,
            listed,
            remaining,
            missing,
            self: yield* service.tokenSelf(),
          };
        }),
      ),
    );

    expect(Result.getFailure(result.again)).toMatchObject({
      value: { reason: "upstream", code: "checkpoint_already_exists" },
    });
    expect(result.fork).toMatchObject({ name: "sbx-fork", labels: ["template"] });
    expect(Result.getFailure(result.unknown)).toMatchObject({
      value: { reason: "upstream", code: "checkpoint_not_found" },
    });
    expect(result.self.spritesCreated).toBe(2);
    expect(result.listed.map((each) => each.id)).toEqual(["golden", "second"]);
    expect(result.remaining.map((each) => each.id)).toEqual(["second"]);
    expect(Result.getFailure(result.missing)).toMatchObject({ value: { reason: "upstream" } });
  });

  it("fails to list a suspended Sprite's checkpoints until it is started, as Sprites does", async () => {
    const layer = sprites(
      "sbx-",
      platform.sdk({
        sprites: [{ id: "template", name: "sbx-template", status: "suspended", labels: [] }],
      }),
    );

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          const suspended = yield* Effect.result(service.listCheckpoints("sbx-template"));

          yield* service.start("sbx-template");

          return { suspended, started: yield* service.listCheckpoints("sbx-template") };
        }),
      ),
    );

    expect(Result.getFailure(result.suspended)).toMatchObject({
      value: { reason: "upstream", code: "internal_error" },
    });
    expect(result.started).toEqual([]);
  });

  it("mints and revokes a child token narrowed to the prefix", async () => {
    const layer = sprites("sbx-", platform.sdk({}));

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          const child = yield* service.mintToken({
            ttl: "1 hour",
            namePrefix: "sbx-child-",
            maxSprites: 2,
            sprites: new Map([["*", ["read", "create", "exec"]]]),
          });

          const named = yield* service.mintToken({
            ttl: "10 minutes",
            sprites: new Map([["sbx-one", ["proxy"]]]),
          });

          yield* service.revokeToken(child.token);
          yield* service.revokeToken(named.token);

          return { child, again: yield* Effect.result(service.revokeToken(child.token)) };
        }),
      ),
    );

    expect(Redacted.isRedacted(result.child.token)).toBe(true);
    expect(JSON.stringify(result.child)).not.toContain(Redacted.value(result.child.token));
    expect(Result.getFailure(result.again)).toMatchObject({ value: { reason: "upstream" } });
  });

  it("creates, lists and deletes org- and cluster-scoped service grants", async () => {
    const layer = sprites(
      "sbx-",
      platform.sdk({
        sprites: [
          { name: "sbx-brain", labels: [] },
          { name: "sbx-target", labels: [] },
        ],
      }),
    );

    const result = value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          const org = yield* service.createGrant({
            scope: "org",
            id: "brain-sshd",
            service: "sshd",
            sourceLabels: ["brain"],
            targetLabels: ["sandbox"],
          });

          const unknownService = yield* Effect.result(
            service.createGrant({
              scope: "cluster",
              cluster: "default",
              id: "direct",
              service: "sshd",
              source: "sbx-brain",
              target: "sbx-target",
            }),
          );

          yield* service.putService("sbx-target", "sshd", {
            endpoint: { port: 2222, protocol: "tcp" },
          });

          const cluster = yield* service.createGrant({
            scope: "cluster",
            cluster: "default",
            id: "direct",
            service: "sshd",
            source: "sbx-brain",
            target: "sbx-target",
            description: "Brain to Sandbox",
          });

          const listed = {
            org: yield* service.listGrants({ scope: "org" }),
            cluster: yield* service.listGrants({ scope: "cluster", cluster: "default" }),
          };

          yield* service.deleteGrant(org);
          yield* service.deleteGrant(cluster);

          return {
            org,
            unknownService,
            cluster,
            listed,
            after: yield* service.listGrants({ scope: "cluster", cluster: "default" }),
          };
        }),
      ),
    );

    expect(result.org).toMatchObject({
      id: "brain-sshd",
      service: "sshd",
      scope: "org",
      sourceLabels: ["brain"],
      targetLabels: ["sandbox"],
    });
    expect(Result.getFailure(result.unknownService)).toMatchObject({
      value: { reason: "upstream", code: "invalid_service_ref" },
    });
    expect(result.cluster).toMatchObject({
      id: "direct",
      scope: "cluster",
      cluster: "default",
      source: "sbx-brain",
      target: "sbx-target",
      description: "Brain to Sandbox",
    });
    expect(result.listed.org.map((grant) => grant.id)).toEqual(["brain-sshd"]);
    expect(result.listed.cluster).toEqual([result.cluster]);
    expect(result.after).toEqual([]);
  });

  it("returns no output when asked to discard it", async () => {
    const result = value(
      await run(
        sprites(
          "sbx-",
          platform.sdk({ sprites: [{ name: "sbx-one", labels: [] }], exec: () => exitSeven }),
        ),
        (service) => service.exec("sbx-one", ["true"], { discardOutput: true }),
      ),
    );

    expect(result).toEqual({ stdout: "", stderr: "", exitCode: 7 });
  });

  it("lists every grant in a scope, across pages", async () => {
    const listed = value(
      await run(sprites("sbx-", platform.sdk({})), (service) =>
        Effect.gen(function* () {
          for (const id of ["one", "two", "three"])
            yield* service.createGrant({
              scope: "org",
              id,
              service: "sshd",
              sourceLabels: ["brain"],
              targetLabels: ["sandbox"],
            });

          return yield* service.listGrants({ scope: "org" });
        }),
      ),
    );

    expect(listed.map((grant) => grant.id)).toEqual(["one", "two", "three"]);
  });

  it("hides and refuses to delete cluster grants outside the prefix", async () => {
    const result = value(
      await Effect.runPromise(
        Effect.result(
          Effect.gen(function* () {
            const sdk = yield* SpritesSdk;
            const service = yield* Sprites;

            yield* sdk.putService("brain-target", "sshd", {
              endpoint: { port: 2222, protocol: "tcp" },
            });

            const foreign = yield* sdk.createGrant({
              scope: "cluster",
              cluster: "default",
              id: "foreign",
              service: "sshd",
              source: "brain-source",
              target: "brain-target",
            });

            return {
              listed: yield* service.listGrants({ scope: "cluster", cluster: "default" }),
              deleted: yield* Effect.result(service.deleteGrant(foreign)),
              unnamed: yield* Effect.result(service.deleteGrant({ ...foreign, cluster: null })),
              after: yield* sdk.listGrants({ scope: "cluster", cluster: "default" }),
            };
          }).pipe(
            Effect.provide(
              Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(
                Layer.provideMerge(
                  platform.sdk({
                    sprites: [
                      { name: "brain-source", labels: [] },
                      { name: "brain-target", labels: [] },
                    ],
                  }),
                ),
                Layer.provide(globalFetch),
              ),
            ),
          ),
        ),
      ),
    );

    expect(result.listed).toEqual([]);
    expect(Result.getFailure(result.deleted)).toMatchObject({ value: { reason: "prefix" } });
    expect(Result.getFailure(result.unnamed)).toMatchObject({ value: { reason: "invalid" } });
    expect(result.after.map((grant) => grant.id)).toEqual(["foreign"]);
  });
});

describe("SpritesSdk.layer against an offline REST API", () => {
  const production = (prefix: Prefix, token = "fixture") =>
    Sprites.layer({ prefix, token: Redacted.make(token) }).pipe(
      Layer.provide(ExecSocket.layerTest(() => undefined)),
    );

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

  it("creates from a container image only when one is given, and reads it back", async () => {
    const image = "ghcr.io/acme/base:sha-1@sha256:" + "a".repeat(64);
    const requests: Request[] = [];

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));

      return Response.json({
        ...spriteResponse({ name: "sbx-image", labels: ["sandbox"] }),
        config: { image_url: image },
      });
    });

    const created = value(
      await run(production("sbx-"), (service) =>
        service.create("sbx-image", ["sandbox"], { image }),
      ),
    );

    expect(await requests[0]!.json()).toEqual({
      name: "sbx-image",
      url_settings: { auth: "sprite", private_access: "admins" },
      labels: ["sandbox"],
      config: { image_url: image },
    });
    expect(created.image).toBe(image);
  });

  it("rejects a Sprite whose name differs from the one asked for", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(spriteResponse({ name: "brain-other", labels: [] })),
    );

    expect(
      Result.getFailure(await run(production("brain-"), (service) => service.get("brain-one"))),
    ).toMatchObject({
      value: { reason: "invalid" },
    });
  });

  it("rejects list results outside its prefix", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(spriteList([{ id: "one", name: "sbx-one", status: "warm", labels: [] }])),
    );

    expect(
      Result.getFailure(await run(production("brain-"), (service) => service.list())),
    ).toMatchObject({
      value: { reason: "prefix" },
    });
  });

  it("sends the pinned API version header, the Bearer token and the mint request", async () => {
    const requests = fakeApi();

    value(
      await run(production("sbx-", "fixture-sbx"), (service) =>
        service.mintToken({
          ttl: "90 minutes",
          namePrefix: "sbx-child-",
          maxSprites: 3,
          sprites: new Map([["*", ["read", "exec"]]]),
        }),
      ),
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers.get("Authorization")).toBe("Bearer fixture-sbx");
    expect(requests[0]!.headers.get("Sprites-Api-Version")).toBe(SPRITES_API_VERSION);
    expect(await requests[0]!.json()).toEqual({
      ttl: 5400,
      name_prefix: "sbx-child-",
      max_sprites: 3,
      sprites: { "*": ["read", "exec"] },
    });
  });

  it("reports only the code of a failed mutation, never its message or token", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { code: "sprite_action_not_allowed", message: "Bearer secret-fixture" } },
        { status: 403 },
      ),
    );

    const result = await run(production("sbx-", "secret-fixture"), (service) =>
      service.stop("sbx-one"),
    );

    expect(Result.getFailure(result)).toMatchObject({
      value: { reason: "upstream", code: "sprite_action_not_allowed" },
    });
    expect(JSON.stringify(result)).not.toContain("secret-fixture");
  });

  it("reads a child's creation limit from its CreateLimits caveat", async () => {
    fakeApi();

    const minted = value(
      await run(production("sbx-", "fixture-root"), (service) =>
        Effect.all({
          child: service.mintToken({
            ttl: "1 hour",
            namePrefix: "sbx-",
            maxSprites: 40,
            sprites: new Map([["*", ["read", "create"]]]),
          }),
          root: service.tokenSelf(),
        }),
      ),
    );

    const self = value(
      await run(production("sbx-", Redacted.value(minted.child.token)), (service) =>
        service.tokenSelf(),
      ),
    );

    expect(minted.root.maxSprites).toBeNull();
    expect(self).toMatchObject({ maxSprites: 40, spritesCreated: 0, maxChildTtlSeconds: 0 });
  });

  it("layerReloading sends the token current at each call", async () => {
    const requests = fakeApi();
    const token = Ref.makeUnsafe("fixture-first");
    const reads = Ref.makeUnsafe(0);

    const current = Ref.update(reads, (count) => count + 1).pipe(
      Effect.andThen(Ref.get(token)),
      Effect.map(Redacted.make),
    );

    const layer = Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(
      Layer.provide(SpritesSdk.layerReloading(current)),
      Layer.provide(ExecSocket.layerTest(() => undefined)),
    );

    value(
      await run(layer, (service) =>
        Effect.gen(function* () {
          yield* service.tokenSelf();
          yield* service.tokenSelf();
          yield* Ref.set(token, "fixture-second");
          yield* service.tokenSelf();
        }),
      ),
    );

    expect(Effect.runSync(Ref.get(reads))).toBe(3);
    expect(requests.map((request) => request.headers.get("Authorization"))).toEqual([
      "Bearer fixture-first",
      "Bearer fixture-first",
      "Bearer fixture-second",
    ]);
  });

  it("layerReloading fails a call, credential-free, when the token cannot be read", async () => {
    const requests = fakeApi();

    const layer = Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(
      Layer.provide(
        SpritesSdk.layerReloading(Effect.fail(new SpritesError({ reason: "invalid" }))),
      ),
      Layer.provide(ExecSocket.layerTest(() => undefined)),
    );

    const result = await run(layer, (service) => service.tokenSelf());

    expect(Result.getFailure(result)).toMatchObject({ value: { reason: "invalid" } });
    expect(requests).toHaveLength(0);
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
