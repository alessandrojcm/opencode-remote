import { ExecError, SpritesClient, type Sprite, type ExecResult } from "@fly/sprites";
import { Context, Effect, Layer, Redacted, Schema } from "effect";

export type SpriteInfo = Pick<Sprite, "id" | "name" | "status" | "labels" | "url">;

export type { ExecResult } from "@fly/sprites";

/** Project data only: Sprite handles retain their credential-bearing client. */
function spriteInfo({ id, name, status, labels, url }: SpriteInfo): SpriteInfo {
  return { id, name, status, labels, url };
}

export const ExecCommand = Schema.NonEmptyArray(Schema.String.check(Schema.isPattern(/^[^\0]*$/)));

export class SpritesError extends Schema.TaggedError<SpritesError>()("SpritesError", {
  reason: Schema.Literals(["prefix", "invalid", "upstream"]),
}) {}

export interface RestrictedCredential {
  readonly prefix: "brain-" | "sbx-";
  readonly token: Redacted.Redacted<string>;
}

export function checkSpriteName(credential: RestrictedCredential, name: string) {
  return (credential.prefix === "brain-" || credential.prefix === "sbx-") &&
    name.startsWith(credential.prefix) &&
    /^(brain|sbx)-[a-z0-9-]+$/.test(name)
    ? Effect.void
    : Effect.fail(new SpritesError({ reason: "prefix" }));
}

export interface SpritesSdk {
  readonly get: (name: string) => Promise<SpriteInfo>;
  readonly create: (name: string, labels: readonly string[]) => Promise<SpriteInfo>;
  readonly destroy: (name: string) => Promise<void>;
  readonly list: (prefix: string) => Promise<readonly SpriteInfo[]>;
  readonly exec: (
    name: string,
    argv: readonly string[],
    signal: AbortSignal,
  ) => Promise<ExecResult>;
}

interface SpritesOptions extends RestrictedCredential {
  readonly sdk?: SpritesSdk;
}

export function makeSprites(options: SpritesOptions) {
  const client = new SpritesClient(Redacted.value(options.token));

  const sdk: SpritesSdk = options.sdk ?? {
    get: (name: string) => client.getSprite(name),
    create: (name: string, labels: readonly string[]) =>
      client.createSprite(name, {
        labels: [...labels],
        urlSettings: { auth: "sprite", privateAccess: "admins" },
      }),
    destroy: (name: string) => client.deleteSprite(name),
    list: (prefix: string) => client.listAllSprites(prefix),
    exec: async (name: string, argv: readonly string[], signal: AbortSignal) => {
      try {
        return await client
          .sprite(name)
          .execFile(argv[0]!, argv.slice(1), { signal, timeout: 30000 });
      } catch (error) {
        if (error instanceof ExecError) return error.result;

        throw error;
      }
    },
  };

  const guard = (name: string) => checkSpriteName(options, name);

  const record = (name: string, run: () => Promise<SpriteInfo>) =>
    Effect.gen(function* () {
      yield* guard(name);

      const info = yield* Effect.tryPromise({
        try: run,
        catch: () => new SpritesError({ reason: "upstream" }),
      });

      if (info.name !== name) return yield* new SpritesError({ reason: "invalid" });

      return spriteInfo(info);
    });

  return {
    get: (name: string) => record(name, () => sdk.get(name)),
    create: (name: string, labels: readonly string[]) =>
      record(name, () => sdk.create(name, labels)),
    destroy: (name: string) =>
      guard(name).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () => sdk.destroy(name),
            catch: () => new SpritesError({ reason: "upstream" }),
          }),
        ),
      ),
    list: () =>
      Effect.gen(function* () {
        // Validate even at runtime; a malformed injected prefix must not list the organisation.
        yield* guard(`${options.prefix}probe`);

        const data = yield* Effect.tryPromise({
          try: () => sdk.list(options.prefix),
          catch: () => new SpritesError({ reason: "upstream" }),
        });

        yield* Effect.forEach(data, (info) => guard(info.name));

        return data.map(spriteInfo);
      }),
    exec: (name: string, argv: readonly string[]) =>
      Effect.gen(function* () {
        yield* guard(name);

        const command = yield* Schema.decodeUnknownEffect(ExecCommand)(argv).pipe(
          Effect.mapError(() => new SpritesError({ reason: "invalid" })),
        );

        if (!command[0]) return yield* new SpritesError({ reason: "invalid" });

        return yield* Effect.tryPromise({
          try: (signal) => sdk.exec(name, command, signal),
          catch: () => new SpritesError({ reason: "upstream" }),
        });
      }),
  };
}

export class Sprites extends Context.Service<Sprites, ReturnType<typeof makeSprites>>()(
  "@remote-opencode/Sprites",
) {
  static layer = (options: SpritesOptions) => Layer.succeed(Sprites, makeSprites(options));
}
