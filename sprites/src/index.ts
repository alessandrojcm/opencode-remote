import { ExecError, SpritesClient, type Sprite, type ExecResult } from "@fly/sprites";
import { Context, Duration, Effect, Layer, Redacted, Ref, Schema } from "effect";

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

export interface ExecOptions {
  /** How long the command may run before it is abandoned (30 seconds). */
  readonly timeout?: Duration.Input | undefined;
}

const DEFAULT_EXEC_TIMEOUT = "30 seconds";

export interface RestrictedCredential {
  readonly prefix: "brain-" | "sbx-";
  readonly token: Redacted.Redacted<string>;
}

export function checkSpriteName(credential: Pick<RestrictedCredential, "prefix">, name: string) {
  return (credential.prefix === "brain-" || credential.prefix === "sbx-") &&
    name.startsWith(credential.prefix) &&
    /^(brain|sbx)-[a-z0-9-]+$/.test(name)
    ? Effect.void
    : Effect.fail(new SpritesError({ reason: "prefix" }));
}

/**
 * The Sprites platform, unrestricted: no prefix policy and no name checks. Upstream failures
 * are `SpritesError`s with reason `upstream` and no upstream message or cause; a nonzero
 * command exit is an `ExecResult`, not a failure.
 */
export interface SpritesSdkInterface {
  readonly get: (name: string) => Effect.Effect<SpriteInfo, SpritesError>;
  /** Creates a Sprite reachable only by organisation admins, with these labels. */
  readonly create: (
    name: string,
    labels: readonly string[],
  ) => Effect.Effect<SpriteInfo, SpritesError>;
  readonly destroy: (name: string) => Effect.Effect<void, SpritesError>;
  readonly list: (prefix: string) => Effect.Effect<readonly SpriteInfo[], SpritesError>;
  readonly exec: (
    name: string,
    argv: readonly [string, ...string[]],
    options?: ExecOptions,
  ) => Effect.Effect<ExecResult, SpritesError>;
}

const upstream = () => new SpritesError({ reason: "upstream" });

export interface SpritesSdkTestOptions {
  /** Sprites that exist before the first call. */
  readonly sprites?: Iterable<SpriteInfo>;
  /** Command results for existing Sprites; without it every exec fails upstream. */
  readonly exec?: (name: string, argv: readonly [string, ...string[]]) => ExecResult;
}

type Organisation = Readonly<Record<string, SpriteInfo>>;

export class SpritesSdk extends Context.Service<SpritesSdk, SpritesSdkInterface>()(
  "@remote-opencode/SpritesSdk",
) {
  /** `@fly/sprites` over the network with this token. Exec uses the Node WebSocket transport. */
  static readonly layer = (token: Redacted.Redacted<string>) =>
    Layer.sync(SpritesSdk, () => {
      const client = new SpritesClient(Redacted.value(token));

      return SpritesSdk.of({
        get: (name) => Effect.tryPromise({ try: () => client.getSprite(name), catch: upstream }),
        create: (name, labels) =>
          Effect.tryPromise({
            try: () =>
              client.createSprite(name, {
                labels: [...labels],
                urlSettings: { auth: "sprite", privateAccess: "admins" },
              }),
            catch: upstream,
          }),
        destroy: (name) =>
          Effect.tryPromise({ try: () => client.deleteSprite(name), catch: upstream }),
        list: (prefix) =>
          Effect.tryPromise({ try: () => client.listAllSprites(prefix), catch: upstream }),
        exec: (name, [file, ...args], options) =>
          Effect.tryPromise({
            try: (signal) =>
              client
                .sprite(name)
                .execFile(file, args, {
                  signal,
                  timeout: Duration.toMillis(
                    Duration.fromInputUnsafe(options?.timeout ?? DEFAULT_EXEC_TIMEOUT),
                  ),
                })
                .catch((error) => {
                  if (error instanceof ExecError) return error.result;

                  throw error;
                }),
            catch: upstream,
          }),
      });
    });

  /** An in-memory organisation: Sprites live in a `Ref` for the Layer's lifetime. */
  static readonly layerTest = (options: SpritesSdkTestOptions = {}) =>
    Layer.effect(
      SpritesSdk,
      Effect.gen(function* () {
        const state = yield* Ref.make<Organisation>(
          Object.fromEntries([...(options.sprites ?? [])].map((info) => [info.name, info])),
        );

        const existing = (name: string) =>
          Ref.get(state).pipe(
            Effect.flatMap((sprites) =>
              Object.hasOwn(sprites, name)
                ? Effect.succeed(sprites[name]!)
                : Effect.fail(upstream()),
            ),
          );

        return SpritesSdk.of({
          get: existing,
          create: (name, labels) =>
            Ref.modify(state, (sprites): readonly [SpriteInfo | undefined, Organisation] => {
              if (Object.hasOwn(sprites, name)) return [undefined, sprites];

              const info: SpriteInfo = {
                id: `test-${name}`,
                name,
                status: "cold",
                labels: [...labels],
              };

              return [info, { ...sprites, [name]: info }];
            }).pipe(
              Effect.flatMap((info) => (info ? Effect.succeed(info) : Effect.fail(upstream()))),
            ),
          destroy: (name) =>
            existing(name).pipe(
              Effect.andThen(
                Ref.update(state, (sprites) =>
                  Object.fromEntries(Object.entries(sprites).filter(([key]) => key !== name)),
                ),
              ),
            ),
          list: (prefix) =>
            Ref.get(state).pipe(
              Effect.map((sprites) =>
                Object.values(sprites).filter((info) => info.name.startsWith(prefix)),
              ),
            ),
          exec: (name, argv) =>
            existing(name).pipe(
              Effect.flatMap(() =>
                options.exec ? Effect.succeed(options.exec(name, argv)) : Effect.fail(upstream()),
              ),
            ),
        });
      }),
    );
}

/**
 * Sprites restricted to one credential's prefix. Every named operation checks the name
 * before reaching the platform; list rejects results outside the prefix.
 */
export interface SpritesInterface {
  readonly get: (name: string) => Effect.Effect<SpriteInfo, SpritesError>;
  readonly create: (
    name: string,
    labels: readonly string[],
  ) => Effect.Effect<SpriteInfo, SpritesError>;
  readonly destroy: (name: string) => Effect.Effect<void, SpritesError>;
  readonly list: () => Effect.Effect<readonly SpriteInfo[], SpritesError>;
  readonly exec: (
    name: string,
    argv: readonly string[],
    options?: ExecOptions,
  ) => Effect.Effect<ExecResult, SpritesError>;
}

export class Sprites extends Context.Service<Sprites, SpritesInterface>()(
  "@remote-opencode/Sprites",
) {
  /** Sprites over whichever `SpritesSdk` is provided. */
  static readonly layerWithSdk = (policy: Pick<RestrictedCredential, "prefix">) =>
    Layer.effect(
      Sprites,
      Effect.gen(function* () {
        const sdk = yield* SpritesSdk;

        const guard = (name: string) => checkSpriteName(policy, name);

        const record = (name: string, run: Effect.Effect<SpriteInfo, SpritesError>) =>
          Effect.gen(function* () {
            yield* guard(name);

            const info = yield* run;

            if (info.name !== name) return yield* new SpritesError({ reason: "invalid" });

            return spriteInfo(info);
          });

        return Sprites.of({
          get: (name) => record(name, sdk.get(name)),
          create: (name, labels) => record(name, sdk.create(name, labels)),
          destroy: (name) => guard(name).pipe(Effect.andThen(sdk.destroy(name))),
          list: () =>
            Effect.gen(function* () {
              // Validate even at runtime; a malformed prefix must not list the organisation.
              yield* guard(`${policy.prefix}probe`);

              const data = yield* sdk.list(policy.prefix);

              yield* Effect.forEach(data, (info) => guard(info.name));

              return data.map(spriteInfo);
            }),
          exec: (name, argv, options) =>
            Effect.gen(function* () {
              yield* guard(name);

              const command = yield* Schema.decodeUnknownEffect(ExecCommand)(argv).pipe(
                Effect.mapError(() => new SpritesError({ reason: "invalid" })),
              );

              if (!command[0]) return yield* new SpritesError({ reason: "invalid" });

              return yield* sdk.exec(name, command, options);
            }),
        });
      }),
    );

  /** Production: the credential's prefix over `@fly/sprites` with its token. */
  static readonly layer = (credential: RestrictedCredential) =>
    Sprites.layerWithSdk(credential).pipe(Layer.provide(SpritesSdk.layer(credential.token)));
}
