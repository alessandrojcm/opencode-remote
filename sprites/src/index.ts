import { ExecError, SpritesClient, type Sprite, type ExecResult } from "@fly/sprites";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  SynchronizedRef,
} from "effect";
import { FetchHttpClient } from "effect/http";
import {
  ServiceRuntime,
  ForkEvent,
  GrantEvent,
  caveatMaxSprites,
  decodeErrorBody,
  keepAwakeLease,
  serviceGrant,
  streamOutcome,
  type GrantScope,
  type KeepAwakeLease,
  type MintedToken,
  type ServiceDefinition,
  type ServiceGrant,
  type ServiceGrantRef,
  type ServiceGrantSpec,
  type ServiceInfo,
  type TokenInfo,
  type TokenMint,
} from "./api.ts";
import { SPRITES_API_VERSION } from "./api-version.ts";
import { createClient, createConfig } from "./generated/client/index.ts";
import * as api from "./generated/sdk.gen.ts";

export type SpriteInfo = Pick<Sprite, "id" | "name" | "status" | "labels" | "url">;

/** A Sprite checkpoint: its id (`v1`, … unless chosen), creation time and comment. */
export interface CheckpointInfo {
  readonly id: string;
  readonly createTime: string | null;
  readonly comment: string | null;
}

export type { ExecResult } from "@fly/sprites";

export type {
  GrantScope,
  KeepAwakeLease,
  MintedToken,
  ServiceDefinition,
  ServiceGrant,
  ServiceGrantRef,
  ServiceGrantSpec,
  ServiceInfo,
  TokenInfo,
  TokenMint,
} from "./api.ts";

export { SPRITES_API_VERSION } from "./api-version.ts";

/** Project data only: Sprite handles retain their credential-bearing client. */
function spriteInfo({ id, name, status, labels, url }: SpriteInfo): SpriteInfo {
  return { id, name, status, labels, url };
}

export const ExecCommand = Schema.NonEmptyArray(Schema.String.check(Schema.isPattern(/^[^\0]*$/)));

export class SpritesError extends Schema.TaggedError<SpritesError>()("SpritesError", {
  reason: Schema.Literals(["prefix", "invalid", "upstream"]),
  /** The API's machine-readable error code, such as `sprite_name_prefix`; never its message. */
  code: Schema.optional(Schema.String),
}) {}

export interface ExecOptions {
  /** How long the command may run before it is abandoned (30 seconds). */
  readonly timeout?: Duration.Input | undefined;
  /**
   * The command's whole stdin, sent as the request body over HTTP exec rather than in argv, so
   * a credential never appears in a process list.
   */
  readonly input?: Redacted.Redacted<string> | undefined;
}

const DEFAULT_EXEC_TIMEOUT = "30 seconds";

const SPRITES_API_URL = "https://api.sprites.dev";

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
 * are `SpritesError`s with reason `upstream`, at most the API's error code, and no upstream
 * message or cause; a nonzero command exit is an `ExecResult`, not a failure.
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
  /**
   * Replaces the Sprite's labels. (The API rejects the spec's `add_labels`/`remove_labels`, so
   * there is no partial update; read with `get` first.) Restricted tokens cannot change labels.
   */
  readonly setLabels: (
    name: string,
    labels: readonly string[],
  ) => Effect.Effect<void, SpritesError>;
  readonly start: (name: string) => Effect.Effect<void, SpritesError>;
  /** A warm stop. */
  readonly stop: (name: string) => Effect.Effect<void, SpritesError>;
  /** Replaces the Sprite's single lease (last write wins); at most `KeepAwakeLease.maxMs`. */
  readonly keepAwake: (
    name: string,
    duration: Duration.Input,
  ) => Effect.Effect<KeepAwakeLease, SpritesError>;
  readonly getKeepAwake: (name: string) => Effect.Effect<KeepAwakeLease, SpritesError>;
  readonly releaseKeepAwake: (name: string) => Effect.Effect<KeepAwakeLease, SpritesError>;
  /** Creates or replaces a service. */
  readonly putService: (
    name: string,
    service: string,
    definition: ServiceDefinition,
  ) => Effect.Effect<void, SpritesError>;
  readonly getService: (name: string, service: string) => Effect.Effect<ServiceInfo, SpritesError>;
  readonly checkpoint: (
    name: string,
    id: string,
    comment?: string,
  ) => Effect.Effect<void, SpritesError>;
  readonly listCheckpoints: (
    name: string,
  ) => Effect.Effect<readonly CheckpointInfo[], SpritesError>;
  readonly deleteCheckpoint: (name: string, id: string) => Effect.Effect<void, SpritesError>;
  /** A new Sprite from one of `name`'s checkpoints. */
  readonly fork: (
    name: string,
    checkpoint: string,
    newName: string,
  ) => Effect.Effect<SpriteInfo, SpritesError>;
  readonly mintToken: (mint: TokenMint) => Effect.Effect<MintedToken, SpritesError>;
  readonly revokeToken: (token: Redacted.Redacted<string>) => Effect.Effect<void, SpritesError>;
  readonly tokenSelf: () => Effect.Effect<TokenInfo, SpritesError>;
  readonly createGrant: (grant: ServiceGrantSpec) => Effect.Effect<ServiceGrant, SpritesError>;
  readonly listGrants: (scope: GrantScope) => Effect.Effect<readonly ServiceGrant[], SpritesError>;
  readonly deleteGrant: (grant: ServiceGrantRef) => Effect.Effect<void, SpritesError>;
}

const upstream = () => new SpritesError({ reason: "upstream" });

export interface SpritesSdkTestOptions {
  /** Sprites that exist before the first call. */
  readonly sprites?: Iterable<SpriteInfo>;
  /** Command results for existing Sprites; without it every exec fails upstream. */
  readonly exec?: (name: string, argv: readonly [string, ...string[]]) => ExecResult;
}

const ProcessFields = Schema.Union([
  Schema.Struct({ argv: Schema.Array(Schema.String) }),
  Schema.Struct({ shell: Schema.String }),
]);

const isArgv = Schema.is(Schema.Struct({ argv: Schema.Array(Schema.String) }));

function serviceBody(definition: ServiceDefinition) {
  const process = definition.process;

  return {
    endpoint: definition.endpoint ?? null,
    process:
      process && Schema.is(ProcessFields)(process)
        ? isArgv(process)
          ? { argv: [...process.argv] }
          : { shell: process.shell }
        : null,
    restart: definition.restart ?? "always",
    needs: definition.needs ? [...definition.needs] : null,
    description: definition.description ?? null,
  };
}

export class SpritesSdk extends Context.Service<SpritesSdk, SpritesSdkInterface>()(
  "@remote-opencode/SpritesSdk",
) {
  /**
   * The Sprites API with this token: `@fly/sprites` for Sprite CRUD and exec (Node WebSocket
   * transport), and the generated beta client, over `FetchHttpClient.Fetch`, for the rest.
   */
  static readonly layer = (token: Redacted.Redacted<string>) =>
    Layer.effect(SpritesSdk, SpritesSdk.platform(token));

  /**
   * As `layer`, but `token` is read before every call, so a replaced token (a rotated child
   * written to the Brain's token file) is used from the next call on, with no restart. The
   * platform clients are rebuilt only when the token changes.
   */
  static readonly layerReloading = (
    token: Effect.Effect<Redacted.Redacted<string>, SpritesError>,
  ) =>
    Layer.effect(
      SpritesSdk,
      Effect.gen(function* () {
        const fetch = yield* FetchHttpClient.Fetch;

        const cached = yield* SynchronizedRef.make<
          Option.Option<{ readonly token: string; readonly sdk: SpritesSdkInterface }>
        >(Option.none());

        const current = token.pipe(
          Effect.flatMap((next) =>
            SynchronizedRef.modifyEffect(cached, (entry) =>
              Option.isSome(entry) && entry.value.token === Redacted.value(next)
                ? Effect.succeed([entry.value.sdk, entry] as const)
                : SpritesSdk.platform(next).pipe(
                    Effect.provideService(FetchHttpClient.Fetch, fetch),
                    Effect.map(
                      (sdk) => [sdk, Option.some({ token: Redacted.value(next), sdk })] as const,
                    ),
                  ),
            ),
          ),
        );

        return SpritesSdk.of({
          get: (name) => Effect.flatMap(current, (sdk) => sdk.get(name)),
          create: (name, labels) => Effect.flatMap(current, (sdk) => sdk.create(name, labels)),
          destroy: (name) => Effect.flatMap(current, (sdk) => sdk.destroy(name)),
          list: (prefix) => Effect.flatMap(current, (sdk) => sdk.list(prefix)),
          exec: (name, argv, options) =>
            Effect.flatMap(current, (sdk) => sdk.exec(name, argv, options)),
          setLabels: (name, labels) =>
            Effect.flatMap(current, (sdk) => sdk.setLabels(name, labels)),
          start: (name) => Effect.flatMap(current, (sdk) => sdk.start(name)),
          stop: (name) => Effect.flatMap(current, (sdk) => sdk.stop(name)),
          keepAwake: (name, duration) =>
            Effect.flatMap(current, (sdk) => sdk.keepAwake(name, duration)),
          getKeepAwake: (name) => Effect.flatMap(current, (sdk) => sdk.getKeepAwake(name)),
          releaseKeepAwake: (name) => Effect.flatMap(current, (sdk) => sdk.releaseKeepAwake(name)),
          putService: (name, service, definition) =>
            Effect.flatMap(current, (sdk) => sdk.putService(name, service, definition)),
          getService: (name, service) =>
            Effect.flatMap(current, (sdk) => sdk.getService(name, service)),
          checkpoint: (name, id, comment) =>
            Effect.flatMap(current, (sdk) => sdk.checkpoint(name, id, comment)),
          listCheckpoints: (name) => Effect.flatMap(current, (sdk) => sdk.listCheckpoints(name)),
          deleteCheckpoint: (name, id) =>
            Effect.flatMap(current, (sdk) => sdk.deleteCheckpoint(name, id)),
          fork: (name, checkpoint, newName) =>
            Effect.flatMap(current, (sdk) => sdk.fork(name, checkpoint, newName)),
          mintToken: (mint) => Effect.flatMap(current, (sdk) => sdk.mintToken(mint)),
          revokeToken: (child) => Effect.flatMap(current, (sdk) => sdk.revokeToken(child)),
          tokenSelf: () => Effect.flatMap(current, (sdk) => sdk.tokenSelf()),
          createGrant: (grant) => Effect.flatMap(current, (sdk) => sdk.createGrant(grant)),
          listGrants: (scope) => Effect.flatMap(current, (sdk) => sdk.listGrants(scope)),
          deleteGrant: (grant) => Effect.flatMap(current, (sdk) => sdk.deleteGrant(grant)),
        });
      }),
    );

  /** The production platform for one token; `layer` and `layerReloading` build it. */
  private static readonly platform = (token: Redacted.Redacted<string>) =>
    Effect.gen(function* () {
      const fetch = yield* FetchHttpClient.Fetch;
      const client = new SpritesClient(Redacted.value(token));

      // effect-boundary: the generated Hey API client takes its transport as a `fetch` option.
      const http = createClient(
        createConfig({
          baseUrl: SPRITES_API_URL,
          fetch,
          auth: () => Redacted.value(token),
          headers: { "Sprites-Api-Beta": SPRITES_API_VERSION },
        }),
      );

      /** A generated call (with `throwOnError`): its typed data, or its error code. */
      const call = <A>(send: (signal: AbortSignal) => Promise<{ readonly data: A }>) =>
        Effect.tryPromise({
          try: send,
          catch: (error) =>
            new SpritesError({
              reason: "upstream",
              code: Option.getOrUndefined(decodeErrorBody(error))?.error.code,
            }),
        }).pipe(Effect.map((result) => result.data));

      /**
       * A streamed mutation read as text: HTTP 200 even on failure, so its last NDJSON event
       * decides. The generated types describe the events, not the text body.
       */
      const streamed = <A>(send: (signal: AbortSignal) => Promise<{ readonly data: A }>) =>
        call(send).pipe(
          Effect.flatMap((data) => {
            const body = Schema.decodeUnknownOption(Schema.String)(data);

            if (Option.isNone(body)) return Effect.fail(upstream());

            const outcome = streamOutcome(body.value);

            return outcome.ok
              ? Effect.succeed(outcome.last ?? "")
              : Effect.fail(new SpritesError({ reason: "upstream", code: outcome.code }));
          }),
        );

      const path = (name: string) => ({ name });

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
            try: (signal) => {
              const sprite = client.sprite(name);

              const timeout = Duration.toMillis(
                Duration.fromInputUnsafe(options?.timeout ?? DEFAULT_EXEC_TIMEOUT),
              );

              return (
                options?.input
                  ? sprite.execFileHTTP(file, args, {
                      signal,
                      timeout,
                      input: Redacted.value(options.input),
                    })
                  : sprite.execFile(file, args, { signal, timeout })
              ).catch((error) => {
                if (error instanceof ExecError) return error.result;

                throw error;
              });
            },
            catch: upstream,
          }),
        setLabels: (name, labels) =>
          streamed((signal) =>
            api.updateSprite({
              client: http,
              throwOnError: true,
              signal,
              parseAs: "text",
              path: path(name),
              body: { labels: [...labels] },
            }),
          ).pipe(Effect.asVoid),
        start: (name) =>
          streamed((signal) =>
            api.startSprite({
              client: http,
              throwOnError: true,
              signal,
              parseAs: "text",
              path: path(name),
              body: {},
            }),
          ).pipe(Effect.asVoid),
        stop: (name) =>
          streamed((signal) =>
            api.stopSprite({
              client: http,
              throwOnError: true,
              signal,
              parseAs: "text",
              path: path(name),
              body: {},
            }),
          ).pipe(Effect.asVoid),
        keepAwake: (name, duration) =>
          call((signal) =>
            api.keepAwake({
              client: http,
              throwOnError: true,
              signal,
              path: path(name),
              body: { duration_ms: Duration.toMillis(Duration.fromInputUnsafe(duration)) },
            }),
          ).pipe(Effect.map(keepAwakeLease)),
        getKeepAwake: (name) =>
          call((signal) =>
            api.getKeepAwake({ client: http, throwOnError: true, signal, path: path(name) }),
          ).pipe(Effect.map(keepAwakeLease)),
        releaseKeepAwake: (name) =>
          call((signal) =>
            api.releaseKeepAwake({ client: http, throwOnError: true, signal, path: path(name) }),
          ).pipe(Effect.map(keepAwakeLease)),
        putService: (name, service, definition) =>
          streamed((signal) =>
            api.createService({
              client: http,
              throwOnError: true,
              signal,
              parseAs: "text",
              path: { name, service_name: service },
              body: serviceBody(definition),
            }),
          ).pipe(Effect.asVoid),
        getService: (name, service) =>
          call((signal) =>
            api.getService({
              client: http,
              throwOnError: true,
              signal,
              path: { name, service_name: service },
            }),
          ).pipe(
            Effect.map(({ data }): ServiceInfo => ({
              name: service,
              running: Option.match(Schema.decodeUnknownOption(ServiceRuntime)(data.runtime), {
                onNone: () => false,
                onSome: (runtime) => runtime.running,
              }),
              exposure: data.exposure ?? null,
              internalUrl: data.internal_url ?? null,
              endpoint:
                data.endpoint?.port !== undefined && data.endpoint.protocol !== undefined
                  ? { port: data.endpoint.port, protocol: data.endpoint.protocol }
                  : null,
            })),
          ),
        checkpoint: (name, id, comment) =>
          streamed((signal) =>
            api.createCheckpoint({
              client: http,
              throwOnError: true,
              signal,
              parseAs: "text",
              path: path(name),
              body: comment === undefined ? { id } : { id, comment },
            }),
          ).pipe(Effect.asVoid),
        listCheckpoints: (name) =>
          call((signal) =>
            api.listCheckpoints({ client: http, throwOnError: true, signal, path: path(name) }),
          ).pipe(
            Effect.map((checkpoints) =>
              checkpoints.map((checkpoint): CheckpointInfo => ({
                id: checkpoint.id,
                createTime: checkpoint.create_time,
                comment: checkpoint.comment ?? null,
              })),
            ),
          ),
        deleteCheckpoint: (name, id) =>
          call((signal) =>
            api.deleteCheckpoint({
              client: http,
              throwOnError: true,
              signal,
              path: { name, checkpoint_id: id },
            }),
          ).pipe(Effect.asVoid),
        fork: (name, checkpoint, newName) =>
          streamed((signal) =>
            api.forkSprite({
              client: http,
              throwOnError: true,
              signal,
              parseAs: "text",
              path: path(name),
              body: { id: checkpoint, new_sprite_name: newName },
            }),
          ).pipe(
            Effect.flatMap((last) =>
              Schema.decodeUnknownEffect(ForkEvent)(last).pipe(
                Effect.mapError(() => new SpritesError({ reason: "invalid" })),
              ),
            ),
            Effect.map(({ sprite }): SpriteInfo => ({
              id: sprite.id,
              name: sprite.name,
              status: sprite.status,
              labels: [...(sprite.labels ?? [])],
              url: sprite.url,
            })),
          ),
        mintToken: (mint) =>
          call((signal) =>
            api.createToken({
              client: http,
              throwOnError: true,
              signal,
              body: {
                ttl: Math.ceil(Duration.toSeconds(Duration.fromInputUnsafe(mint.ttl))),
                description: mint.description,
                name_prefix: mint.namePrefix,
                max_sprites: mint.maxSprites,
                sprites: mint.sprites
                  ? Object.fromEntries(
                      [...mint.sprites].map(([key, actions]) => [key, [...actions]]),
                    )
                  : undefined,
                labels: mint.labels ? [...mint.labels] : undefined,
                ssh_key: mint.sshKey,
              },
            }),
          ).pipe(
            Effect.map((created): MintedToken => ({
              id: created.id ?? null,
              token: Redacted.make(created.token),
              expiresAt: created.expires_at ?? null,
            })),
          ),
        revokeToken: (token) =>
          call((signal) =>
            api.revokeChildToken({
              client: http,
              throwOnError: true,
              signal,
              body: { token: Redacted.value(token) },
            }),
          ).pipe(Effect.asVoid),
        tokenSelf: () =>
          call((signal) => api.getTokenSelf({ client: http, throwOnError: true, signal })).pipe(
            Effect.map((self): TokenInfo => ({
              id: self.id,
              format: self.format,
              maxChildTtlSeconds: self.max_child_ttl,
              spritesCreated: self.sprites_created ?? null,
              maxSprites: caveatMaxSprites(self.caveats),
              expiresAt: self.expires_at ?? null,
            })),
          ),
        createGrant: (grant) =>
          (grant.scope === "org"
            ? streamed((signal) =>
                api.createServiceGrant({
                  client: http,
                  throwOnError: true,
                  signal,
                  parseAs: "text",
                  body: {
                    id: grant.id,
                    service_name: grant.service,
                    source: { labels_all: [...grant.sourceLabels] },
                    target: { labels_all: [...grant.targetLabels] },
                    description: grant.description,
                  },
                }),
              )
            : streamed((signal) =>
                api.createClusterServiceGrant({
                  client: http,
                  throwOnError: true,
                  signal,
                  parseAs: "text",
                  path: { cluster: grant.cluster },
                  body: {
                    id: grant.id,
                    service_name: grant.service,
                    source_ref: grant.source,
                    target_ref: `${grant.target}/${grant.service}`,
                    description: grant.description,
                  },
                }),
              )
          ).pipe(
            Effect.flatMap((last) =>
              Schema.decodeUnknownEffect(GrantEvent)(last).pipe(
                Effect.map(serviceGrant),
                Effect.mapError(() => new SpritesError({ reason: "invalid" })),
              ),
            ),
          ),
        listGrants: (scope) =>
          (scope.scope === "org"
            ? call((signal) => api.listServiceGrants({ client: http, throwOnError: true, signal }))
            : call((signal) =>
                api.listClusterServiceGrants({
                  client: http,
                  throwOnError: true,
                  signal,
                  path: { cluster: scope.cluster },
                }),
              )
          ).pipe(Effect.map((page) => page.data.map(serviceGrant))),
        deleteGrant: (grant) =>
          (grant.scope === "org" || grant.cluster === null
            ? streamed((signal) =>
                api.deleteServiceGrant({
                  client: http,
                  throwOnError: true,
                  signal,
                  parseAs: "text",
                  path: { service_name: grant.service, id: grant.id },
                }),
              )
            : streamed((signal) =>
                api.deleteClusterServiceGrant({
                  client: http,
                  throwOnError: true,
                  signal,
                  parseAs: "text",
                  path: {
                    cluster: grant.cluster ?? "",
                    service_name: grant.service,
                    id: grant.id,
                  },
                }),
              )
          ).pipe(Effect.asVoid),
      });
    });

  /** An in-memory organisation: Sprites live in a `Ref` for the Layer's lifetime. */
  static readonly layerTest = (options: SpritesSdkTestOptions = {}) =>
    Layer.effect(
      SpritesSdk,
      Effect.gen(function* () {
        const state = yield* SynchronizedRef.make<Organisation>({
          sprites: Object.fromEntries(
            [...(options.sprites ?? [])].map((info) => [info.name, info]),
          ),
          leases: {},
          services: {},
          checkpoints: [],
          grants: [],
          tokens: [],
          minted: 0,
          created: 0,
        });

        const existing = (name: string) =>
          SynchronizedRef.get(state).pipe(
            Effect.flatMap((org) =>
              Object.hasOwn(org.sprites, name)
                ? Effect.succeed(org.sprites[name]!)
                : Effect.fail(upstream()),
            ),
          );

        /** Applies `change` to the organisation; a failure leaves it unchanged. */
        const modify = <A>(
          change: (org: Organisation) => Effect.Effect<readonly [A, Organisation], SpritesError>,
        ) => SynchronizedRef.modifyEffect(state, change);

        const lease = (name: string) =>
          Effect.gen(function* () {
            yield* existing(name);

            const now = yield* Clock.currentTimeMillis;
            const org = yield* SynchronizedRef.get(state);
            const until = org.leases[name];

            return testLease(until !== undefined && until > now ? until : null);
          });

        const addSprite = (org: Organisation, info: SpriteInfo): Organisation => ({
          ...org,
          sprites: { ...org.sprites, [info.name]: info },
          created: org.created + 1,
        });

        return SpritesSdk.of({
          get: existing,
          create: (name, labels) =>
            modify((org) => {
              if (Object.hasOwn(org.sprites, name)) return rejected("already_exists");

              const info: SpriteInfo = {
                id: `test-${name}`,
                name,
                status: "cold",
                labels: [...labels],
              };

              return accepted(info, addSprite(org, info));
            }),
          destroy: (name) =>
            existing(name).pipe(
              Effect.andThen(
                SynchronizedRef.update(state, (org) => ({
                  ...org,
                  sprites: Object.fromEntries(
                    Object.entries(org.sprites).filter(([key]) => key !== name),
                  ),
                })),
              ),
            ),
          list: (prefix) =>
            SynchronizedRef.get(state).pipe(
              Effect.map((org) =>
                Object.values(org.sprites).filter((info) => info.name.startsWith(prefix)),
              ),
            ),
          exec: (name, argv) =>
            existing(name).pipe(
              Effect.flatMap(() =>
                options.exec ? Effect.succeed(options.exec(name, argv)) : Effect.fail(upstream()),
              ),
            ),
          setLabels: (name, labels) =>
            modify((org) => {
              const info = org.sprites[name];

              if (!info) return rejected("not_found");

              return accepted(undefined, {
                ...org,
                sprites: { ...org.sprites, [name]: { ...info, labels: [...new Set(labels)] } },
              });
            }),
          start: (name) =>
            modify((org) => {
              const info = org.sprites[name];

              if (!info) return rejected("not_found");

              return accepted(undefined, {
                ...org,
                sprites: { ...org.sprites, [name]: { ...info, status: "running" } },
              });
            }),
          stop: (name) =>
            modify((org) => {
              const info = org.sprites[name];

              if (!info) return rejected("not_found");

              return accepted(undefined, {
                ...org,
                sprites: { ...org.sprites, [name]: { ...info, status: "warm" } },
              });
            }),
          keepAwake: (name, duration) =>
            Effect.gen(function* () {
              const millis = Duration.toMillis(Duration.fromInputUnsafe(duration));
              const now = yield* Clock.currentTimeMillis;

              yield* modify((org) => {
                if (!Object.hasOwn(org.sprites, name)) return rejected("not_found");

                if (millis > MAX_KEEP_AWAKE_MS) return rejected("invalid_keep_awake_duration");

                return accepted(undefined, {
                  ...org,
                  leases: { ...org.leases, [name]: now + millis },
                });
              });

              return yield* lease(name);
            }),
          getKeepAwake: lease,
          releaseKeepAwake: (name) =>
            existing(name).pipe(
              Effect.andThen(
                SynchronizedRef.update(state, (org) => ({
                  ...org,
                  leases: Object.fromEntries(
                    Object.entries(org.leases).filter(([key]) => key !== name),
                  ),
                })),
              ),
              Effect.andThen(lease(name)),
            ),
          putService: (name, service, definition) =>
            modify((org) => {
              if (!Object.hasOwn(org.sprites, name)) return rejected("not_found");

              const info: ServiceInfo = {
                name: service,
                running: definition.process !== undefined,
                exposure: definition.endpoint
                  ? definition.endpoint.protocol === "tcp"
                    ? "internal"
                    : "authenticated"
                  : null,
                internalUrl: definition.endpoint
                  ? `${definition.endpoint.protocol}://${service}--${name}--default.sprite.internal:${definition.endpoint.port}`
                  : null,
                endpoint: definition.endpoint ?? null,
              };

              return accepted(undefined, {
                ...org,
                services: { ...org.services, [`${name}/${service}`]: info },
              });
            }),
          getService: (name, service) =>
            SynchronizedRef.get(state).pipe(
              Effect.flatMap((org) => {
                const info = org.services[`${name}/${service}`];

                return info
                  ? Effect.succeed(info)
                  : Effect.fail(new SpritesError({ reason: "upstream", code: "not_found" }));
              }),
            ),
          checkpoint: (name, id) =>
            modify((org) => {
              if (!Object.hasOwn(org.sprites, name)) return rejected("not_found");

              if (org.checkpoints.includes(`${name}/${id}`))
                return rejected("checkpoint_already_exists");

              return accepted(undefined, {
                ...org,
                checkpoints: [...org.checkpoints, `${name}/${id}`],
              });
            }),
          listCheckpoints: (name) =>
            existing(name).pipe(
              Effect.andThen(SynchronizedRef.get(state)),
              Effect.map((org) =>
                org.checkpoints
                  .filter((key) => key.startsWith(`${name}/`))
                  .map((key, index): CheckpointInfo => ({
                    id: key.slice(name.length + 1),
                    createTime: new Date(index * 1000).toISOString(),
                    comment: null,
                  })),
              ),
            ),
          deleteCheckpoint: (name, id) =>
            modify((org) => {
              if (!org.checkpoints.includes(`${name}/${id}`)) return rejected("not_found");

              return accepted(undefined, {
                ...org,
                checkpoints: org.checkpoints.filter((key) => key !== `${name}/${id}`),
              });
            }),
          fork: (name, checkpoint, newName) =>
            modify((org) => {
              const source = org.sprites[name];

              if (!source || !org.checkpoints.includes(`${name}/${checkpoint}`))
                return rejected("not_found");

              if (Object.hasOwn(org.sprites, newName)) return rejected("already_exists");

              const info: SpriteInfo = {
                id: `test-${newName}`,
                name: newName,
                status: "running",
                labels: [...source.labels],
              };

              return accepted(info, addSprite(org, info));
            }),
          mintToken: (mint) =>
            modify((org) => {
              if (Duration.toMillis(Duration.fromInputUnsafe(mint.ttl)) <= 0)
                return rejected("invalid_ttl");

              const token = `test-token-${org.minted + 1}`;

              return accepted(
                {
                  id: `test-token-id-${org.minted + 1}`,
                  token: Redacted.make(token),
                  expiresAt: null,
                },
                { ...org, tokens: [...org.tokens, token], minted: org.minted + 1 },
              );
            }),
          revokeToken: (token) =>
            modify((org) => {
              const value = Redacted.value(token);

              if (!org.tokens.includes(value)) return rejected("invalid_token");

              return accepted(undefined, { ...org, tokens: org.tokens.filter((t) => t !== value) });
            }),
          tokenSelf: () =>
            SynchronizedRef.get(state).pipe(
              Effect.map((org): TokenInfo => ({
                id: "test-root",
                format: "macaroon",
                maxChildTtlSeconds: 31_536_000,
                spritesCreated: org.created,
                maxSprites: null,
                expiresAt: null,
              })),
            ),
          createGrant: (spec) =>
            modify((org) => {
              const grant = testGrant(spec);

              if (
                org.grants.some((g) => g.id === grant.id && g.service === grant.service) ||
                (spec.scope === "cluster" &&
                  (!Object.hasOwn(org.sprites, spec.source) ||
                    !Object.hasOwn(org.services, `${spec.target}/${spec.service}`)))
              )
                return rejected("invalid_service_ref");

              return accepted(grant, { ...org, grants: [...org.grants, grant] });
            }),
          listGrants: (scope) =>
            SynchronizedRef.get(state).pipe(
              Effect.map((org) =>
                org.grants.filter((grant) =>
                  scope.scope === "org"
                    ? grant.scope === "org"
                    : grant.scope === "cluster" && grant.cluster === scope.cluster,
                ),
              ),
            ),
          deleteGrant: (ref) =>
            modify((org) => {
              const matches = (g: ServiceGrant) =>
                g.id === ref.id && g.service === ref.service && g.scope === ref.scope;

              if (!org.grants.some(matches)) return rejected("not_found");

              return accepted(undefined, { ...org, grants: org.grants.filter((g) => !matches(g)) });
            }),
        });
      }),
    );
}

const MAX_KEEP_AWAKE_MS = 3_600_000;

const rejected = (code: string) => Effect.fail(new SpritesError({ reason: "upstream", code }));

const accepted = <A>(value: A, org: Organisation) =>
  Effect.succeed<readonly [A, Organisation]>([value, org]);

interface Organisation {
  readonly sprites: Readonly<Record<string, SpriteInfo>>;
  /** Lease ends by Sprite name, in Unix milliseconds. */
  readonly leases: Readonly<Record<string, number>>;
  /** By `<sprite>/<service>`. */
  readonly services: Readonly<Record<string, ServiceInfo>>;
  /** `<sprite>/<checkpoint id>`, oldest first. */
  readonly checkpoints: readonly string[];
  readonly grants: readonly ServiceGrant[];
  /** Live minted token values. */
  readonly tokens: readonly string[];
  readonly minted: number;
  /** Creations, forks included, as `TokenInfo.spritesCreated` counts them. */
  readonly created: number;
}

function testLease(until: number | null): KeepAwakeLease {
  return { until, autoIdle: true, idleTimeoutMs: 30_000, maxMs: MAX_KEEP_AWAKE_MS };
}

function testGrant(spec: ServiceGrantSpec): ServiceGrant {
  return spec.scope === "org"
    ? {
        id: spec.id,
        service: spec.service,
        scope: "org",
        cluster: null,
        sourceLabels: [...spec.sourceLabels],
        targetLabels: [...spec.targetLabels],
        source: null,
        target: null,
        description: spec.description ?? null,
      }
    : {
        id: spec.id,
        service: spec.service,
        scope: "cluster",
        cluster: spec.cluster,
        sourceLabels: [`sprite.sprite:${spec.source}`],
        targetLabels: [`sprite.sprite:${spec.target}`],
        source: spec.source,
        target: spec.target,
        description: spec.description ?? null,
      };
}

/**
 * Sprites restricted to one credential's prefix. Every named operation checks the name
 * before reaching the platform; list rejects results outside the prefix. Minted tokens must be
 * narrowed to the prefix, and cluster grants may only join Sprites inside it.
 */
export interface SpritesInterface extends Omit<SpritesSdkInterface, "list" | "exec"> {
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

        const named = <A>(name: string, run: Effect.Effect<A, SpritesError>) =>
          guard(name).pipe(Effect.andThen(run));

        /** A child must stay inside the prefix: by its name prefix, or by naming each Sprite. */
        const guardMint = (mint: TokenMint) =>
          Effect.gen(function* () {
            const narrowed =
              mint.namePrefix !== undefined && mint.namePrefix.startsWith(policy.prefix);

            if (mint.namePrefix !== undefined && !narrowed)
              return yield* new SpritesError({ reason: "prefix" });

            const keys = [...(mint.sprites?.keys() ?? [])];

            if (!narrowed && keys.length === 0)
              return yield* new SpritesError({ reason: "prefix" });

            yield* Effect.forEach(keys, (key) =>
              key === "*"
                ? narrowed
                  ? Effect.void
                  : Effect.fail(new SpritesError({ reason: "prefix" }))
                : guard(key),
            );
          });

        return Sprites.of({
          get: (name) => record(name, sdk.get(name)),
          create: (name, labels) => record(name, sdk.create(name, labels)),
          destroy: (name) => named(name, sdk.destroy(name)),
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
          setLabels: (name, labels) => named(name, sdk.setLabels(name, labels)),
          start: (name) => named(name, sdk.start(name)),
          stop: (name) => named(name, sdk.stop(name)),
          keepAwake: (name, duration) => named(name, sdk.keepAwake(name, duration)),
          getKeepAwake: (name) => named(name, sdk.getKeepAwake(name)),
          releaseKeepAwake: (name) => named(name, sdk.releaseKeepAwake(name)),
          putService: (name, service, definition) =>
            named(name, sdk.putService(name, service, definition)),
          getService: (name, service) => named(name, sdk.getService(name, service)),
          checkpoint: (name, id, comment) => named(name, sdk.checkpoint(name, id, comment)),
          listCheckpoints: (name) => named(name, sdk.listCheckpoints(name)),
          deleteCheckpoint: (name, id) => named(name, sdk.deleteCheckpoint(name, id)),
          fork: (name, checkpoint, newName) =>
            guard(name).pipe(Effect.andThen(record(newName, sdk.fork(name, checkpoint, newName)))),
          mintToken: (mint) => guardMint(mint).pipe(Effect.andThen(sdk.mintToken(mint))),
          revokeToken: sdk.revokeToken,
          tokenSelf: sdk.tokenSelf,
          createGrant: (grant) =>
            (grant.scope === "cluster"
              ? guard(grant.source).pipe(Effect.andThen(guard(grant.target)))
              : Effect.void
            ).pipe(Effect.andThen(sdk.createGrant(grant))),
          listGrants: sdk.listGrants,
          deleteGrant: sdk.deleteGrant,
        });
      }),
    );

  /** Production: the credential's prefix over the Sprites API with its token. */
  static readonly layer = (credential: RestrictedCredential) =>
    Sprites.layerWithSdk(credential).pipe(Layer.provide(SpritesSdk.layer(credential.token)));
}
