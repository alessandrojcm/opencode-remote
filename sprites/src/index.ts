import { SPRITES_API_URL, SPRITES_API_VERSION, SpritesApi } from "@remote-opencode/sprites-api";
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
  type Types,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import {
  ServiceRuntime,
  caveatMaxSprites,
  errorCodeOfText,
  keepAwakeLease,
  serviceGrant,
  spriteInfo,
  streamOutcome,
  type CheckpointInfo,
  type ExecResult,
  type GrantScope,
  type KeepAwakeLease,
  type MintedToken,
  type ServiceDefinition,
  type ServiceGrant,
  type ServiceGrantRef,
  type ServiceGrantSpec,
  type ServiceInfo,
  type SpriteInfo,
  type TokenInfo,
  type TokenMint,
} from "./api.ts";
import { ExecSocket, runExec } from "./exec.ts";

export type {
  CheckpointInfo,
  ExecResult,
  GrantScope,
  KeepAwakeLease,
  MintedToken,
  ServiceDefinition,
  ServiceGrant,
  ServiceGrantRef,
  ServiceGrantSpec,
  ServiceInfo,
  SpriteInfo,
  TokenInfo,
  TokenMint,
} from "./api.ts";

export {
  ExecSocket,
  ExecSocketError,
  execUrl,
  type ExecCall,
  type ExecResponder,
  type ExecSocketInterface,
} from "./exec.ts";

export { SPRITES_API_URL, SPRITES_API_VERSION } from "@remote-opencode/sprites-api";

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
   * The command's whole stdin, sent as stdin frames on the exec WebSocket session (then
   * end-of-stdin) rather than in argv, so a credential never appears in a process list.
   */
  readonly input?: Redacted.Redacted<string> | undefined;
  /** Read only the exit status: `stdout` and `stderr` come back empty and nothing is kept. */
  readonly discardOutput?: boolean | undefined;
}

const DEFAULT_EXEC_TIMEOUT = "30 seconds";

export interface RestrictedCredential {
  readonly prefix: "brain-" | "sbx-";
  readonly token: Redacted.Redacted<string>;
}

function allowsSpriteName(credential: Pick<RestrictedCredential, "prefix">, name: string) {
  return (
    (credential.prefix === "brain-" || credential.prefix === "sbx-") &&
    name.startsWith(credential.prefix) &&
    /^(brain|sbx)-[a-z0-9-]+$/.test(name)
  );
}

export function checkSpriteName(credential: Pick<RestrictedCredential, "prefix">, name: string) {
  return allowsSpriteName(credential, name)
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
  /**
   * Creates a Sprite reachable only by organisation admins, with these labels, from the Sprites
   * base image or `options.image` (a public image with an explicit tag or digest; fixed at
   * creation).
   */
  readonly create: (
    name: string,
    labels: readonly string[],
    options?: CreateOptions,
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

/** How `create` makes a Sprite. */
export interface CreateOptions {
  /** A public container image, `repository:tag` or `repository[:tag]@sha256:…`; never `latest`. */
  readonly image?: string | undefined;
}

const upstream = () => new SpritesError({ reason: "upstream" });

/**
 * A failed HTTP status, read before the generated decoders: the API answers errors in several
 * shapes (`Error`, `MessageError`, `Problem`, NDJSON error events), and only the code is kept.
 */
class ApiStatusError extends Schema.TaggedError<ApiStatusError>()("ApiStatusError", {
  code: Schema.optional(Schema.String),
}) {}

/** How a generated call fails: transport, a failed status, or a body that does not decode. */
type ApiFailure =
  | HttpClientError.HttpClientError
  | Schema.SchemaError
  | ApiStatusError
  | SpritesApi.SpritesApiError<string, unknown>;

/** Redacts a generated call's failure to the API's error code, when its body names one. */
function failure(error: ApiFailure) {
  return error instanceof ApiStatusError
    ? new SpritesError({ reason: "upstream", code: error.code })
    : upstream();
}

export interface SpritesSdkTestOptions {
  /** Sprites that exist before the first call. */
  readonly sprites?: Iterable<SpriteInfo>;
  /** Command results for existing Sprites; without it every exec fails upstream. */
  readonly exec?: (name: string, argv: readonly [string, ...string[]]) => ExecResult;
}

/**
 * `fields` without its undefined members: the generated payload types are JSON objects, whose
 * index signature admits no `undefined`.
 */
function present<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  // SAFETY: the same members, less those whose value is undefined.
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

function serviceBody(definition: ServiceDefinition) {
  const process = definition.process;

  const body: { readonly argv: readonly string[] } | { readonly shell: string } | null =
    process === undefined
      ? null
      : "argv" in process
        ? { argv: [...process.argv] }
        : { shell: process.shell };

  return {
    endpoint: definition.endpoint ?? null,
    process: body,
    restart: definition.restart ?? "always",
    needs: definition.needs ? [...definition.needs] : null,
    description: definition.description ?? null,
  };
}

export class SpritesSdk extends Context.Service<SpritesSdk, SpritesSdkInterface>()(
  "@remote-opencode/SpritesSdk",
) {
  /**
   * The Sprites API with this token: REST through the generated Effect client over
   * `FetchHttpClient` (the `FetchHttpClient.Fetch` in context when the layer is built), and exec
   * over the `ExecSocket` in context.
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
        const sockets = yield* ExecSocket;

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
                    Effect.provideService(ExecSocket, sockets),
                    Effect.map(
                      (sdk) => [sdk, Option.some({ token: Redacted.value(next), sdk })] as const,
                    ),
                  ),
            ),
          ),
        );

        return SpritesSdk.of({
          get: (name) => Effect.flatMap(current, (sdk) => sdk.get(name)),
          create: (name, labels, options) =>
            Effect.flatMap(current, (sdk) => sdk.create(name, labels, options)),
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
      const sockets = yield* ExecSocket;
      const platform = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

      const http = platform.pipe(
        HttpClient.mapRequest((request) =>
          request.pipe(
            HttpClientRequest.prependUrl(SPRITES_API_URL),
            HttpClientRequest.bearerToken(token),
            HttpClientRequest.setHeader("Sprites-Api-Version", SPRITES_API_VERSION),
          ),
        ),
        HttpClient.transformResponse(
          Effect.flatMap((response) =>
            response.status < 400
              ? Effect.succeed(response)
              : response.text.pipe(
                  Effect.orElseSucceed(() => ""),
                  Effect.flatMap((text) =>
                    Effect.fail(new ApiStatusError({ code: errorCodeOfText(text) })),
                  ),
                ),
          ),
        ),
        // The layer's `fetch`, not whichever one the calling fiber happens to carry.
        HttpClient.transform((effect) =>
          Effect.provideService(effect, FetchHttpClient.Fetch, fetch),
        ),
      );

      const api = SpritesApi.make(http);

      /** A generated call: its decoded result, or a redacted failure carrying the API's code. */
      const call = <A>(effect: Effect.Effect<A, ApiFailure>) => Effect.mapError(effect, failure);

      /**
       * A streamed mutation, whose body the client returns as bytes: HTTP 200 even on failure,
       * so its last NDJSON event decides.
       */
      const streamed = (effect: Effect.Effect<Uint8Array, ApiFailure>) =>
        call(effect).pipe(
          Effect.flatMap((bytes) => {
            const outcome = streamOutcome(new TextDecoder().decode(bytes));

            return outcome.ok
              ? Effect.succeed(outcome.last ?? "")
              : Effect.fail(new SpritesError({ reason: "upstream", code: outcome.code }));
          }),
        );

      const decodeLast =
        <S extends Schema.Decoder<unknown>>(schema: S) =>
        (last: string) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(last).pipe(
            Effect.mapError(() => new SpritesError({ reason: "invalid" })),
          );

      const list = (prefix: string, page: Option.Option<string>, found: readonly SpriteInfo[]) =>
        Effect.gen(function* (): Effect.fn.Return<readonly SpriteInfo[], SpritesError> {
          const sprites = yield* call(
            api.listSprites({
              params: { prefix, continuation_token: Option.getOrUndefined(page) },
            }),
          );

          const all = [...found, ...sprites.sprites.map(spriteInfo)];
          const next = Option.fromNullishOr(sprites.next_continuation_token);

          return sprites.has_more && Option.isSome(next) ? yield* list(prefix, next, all) : all;
        });

      /** Every grant in `scope`, following `next_page_token` across pages. */
      const grants = (
        scope: GrantScope,
        page: Option.Option<string>,
        found: readonly ServiceGrant[],
      ) =>
        Effect.gen(function* (): Effect.fn.Return<readonly ServiceGrant[], SpritesError> {
          const params = { page_token: Option.getOrUndefined(page) };

          const listed = yield* call(
            scope.scope === "org"
              ? api.listServiceGrants({ params })
              : api.listClusterServiceGrants(scope.cluster, { params }),
          );

          const all = [...found, ...listed.data.map(serviceGrant)];
          const next = Option.fromNullishOr(listed.pagination?.next_page_token);

          return Option.isSome(next) ? yield* grants(scope, next, all) : all;
        });

      const encoder = new TextEncoder();

      return SpritesSdk.of({
        get: (name) => call(api.getSprite(name, undefined)).pipe(Effect.map(spriteInfo)),
        create: (name, labels, options) => {
          const payload: Types.Mutable<SpritesApi.CreateSpriteRequest> = {
            name,
            labels: [...labels],
            url_settings: { auth: "sprite", private_access: "admins" },
          };

          if (options?.image !== undefined) payload.config = { image_url: options.image };

          return call(api.createSprite({ payload })).pipe(Effect.map(spriteInfo));
        },
        destroy: (name) => call(api.deleteSprite(name, undefined)),
        list: (prefix) => list(prefix, Option.none(), []),
        exec: (name, command, options) =>
          sockets.connect({ name, command }, token).pipe(
            Effect.flatMap((socket) =>
              runExec(socket, {
                timeout: options?.timeout ?? DEFAULT_EXEC_TIMEOUT,
                stdin: Option.map(Option.fromNullishOr(options?.input), (input) =>
                  encoder.encode(Redacted.value(input)),
                ),
                discardOutput: options?.discardOutput ?? false,
              }),
            ),
            Effect.mapError(() => new SpritesError({ reason: "upstream" })),
          ),
        setLabels: (name, labels) =>
          call(api.updateSprite(name, { payload: { labels: [...labels] } })).pipe(Effect.asVoid),
        start: (name) => streamed(api.startSprite(name, { payload: {} })).pipe(Effect.asVoid),
        stop: (name) => streamed(api.stopSprite(name, { payload: {} })).pipe(Effect.asVoid),
        keepAwake: (name, duration) =>
          call(
            api.keepAwake(name, {
              payload: { duration_ms: Duration.toMillis(Duration.fromInputUnsafe(duration)) },
            }),
          ).pipe(Effect.map(keepAwakeLease)),
        getKeepAwake: (name) =>
          call(api.getKeepAwake(name, undefined)).pipe(Effect.map(keepAwakeLease)),
        releaseKeepAwake: (name) =>
          call(api.releaseKeepAwake(name, undefined)).pipe(Effect.map(keepAwakeLease)),
        putService: (name, service, definition) =>
          streamed(api.createService(name, service, { payload: serviceBody(definition) })).pipe(
            Effect.asVoid,
          ),
        getService: (name, service) =>
          call(api.getService(name, service, undefined)).pipe(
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
          streamed(
            api.createCheckpoint(name, {
              payload: comment === undefined ? { id } : { id, comment },
            }),
          ).pipe(Effect.asVoid),
        listCheckpoints: (name) =>
          call(api.listCheckpoints(name, undefined)).pipe(
            Effect.map((checkpoints) =>
              checkpoints.map((checkpoint): CheckpointInfo => ({
                id: checkpoint.id,
                createTime: checkpoint.create_time,
                comment: checkpoint.comment ?? null,
              })),
            ),
          ),
        deleteCheckpoint: (name, id) => call(api.deleteCheckpoint(name, id, undefined)),
        fork: (name, checkpoint, newName) =>
          streamed(
            api.forkSprite(name, { payload: { id: checkpoint, new_sprite_name: newName } }),
          ).pipe(
            Effect.flatMap(decodeLast(SpritesApi.ForkEvent)),
            Effect.flatMap(({ sprite }) =>
              sprite
                ? Effect.succeed(spriteInfo(sprite))
                : Effect.fail(new SpritesError({ reason: "invalid" })),
            ),
          ),
        mintToken: (mint) =>
          call(
            api.createToken({
              payload: present({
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
              }),
            }),
          ).pipe(
            Effect.map((created): MintedToken => ({
              id: created.id ?? null,
              token: Redacted.make(created.token),
              expiresAt: created.expires_at ?? null,
            })),
          ),
        revokeToken: (token) =>
          call(api.revokeChildToken({ payload: { token: Redacted.value(token) } })),
        tokenSelf: () =>
          call(api.getTokenSelf(undefined)).pipe(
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
            ? streamed(
                api.createServiceGrant({
                  payload: {
                    ...present({ description: grant.description }),
                    id: grant.id,
                    service_name: grant.service,
                    source: { labels_all: [...grant.sourceLabels] },
                    target: { labels_all: [...grant.targetLabels] },
                  },
                }),
              )
            : streamed(
                api.createClusterServiceGrant(grant.cluster, {
                  payload: {
                    ...present({ description: grant.description }),
                    id: grant.id,
                    service_name: grant.service,
                    source_ref: grant.source,
                    target_ref: `${grant.target}/${grant.service}`,
                  },
                }),
              )
          ).pipe(
            Effect.flatMap(decodeLast(SpritesApi.ServiceGrantEvent)),
            Effect.map(serviceGrant),
          ),
        listGrants: (scope) => grants(scope, Option.none(), []),
        deleteGrant: (grant) =>
          (grant.scope === "org"
            ? streamed(api.deleteServiceGrant(grant.service, grant.id, undefined))
            : grant.cluster === null
              ? Effect.fail(new SpritesError({ reason: "invalid" }))
              : streamed(
                  api.deleteClusterServiceGrant(grant.cluster, grant.service, grant.id, undefined),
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
          create: (name, labels, createOptions) =>
            modify((org) => {
              if (Object.hasOwn(org.sprites, name)) return rejected("already_exists");

              const info: Types.Mutable<SpriteInfo> = {
                id: `test-${name}`,
                name,
                status: "cold",
                labels: [...labels],
              };

              if (createOptions?.image !== undefined) info.image = createOptions.image;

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
          // As on Sprites, an exec starts the Sprite whatever its state.
          exec: (name, argv, execOptions) =>
            existing(name).pipe(
              Effect.andThen(
                SynchronizedRef.update(state, (org) => ({
                  ...org,
                  sprites: { ...org.sprites, [name]: { ...org.sprites[name]!, status: "running" } },
                })),
              ),
              Effect.flatMap(() =>
                options.exec ? Effect.succeed(options.exec(name, argv)) : Effect.fail(upstream()),
              ),
              Effect.map((result) =>
                execOptions?.discardOutput ? { ...result, stdout: "", stderr: "" } : result,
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
          // Sprites answers 500 for a suspended Sprite's checkpoint list (2026-12-16); fork works.
          listCheckpoints: (name) =>
            existing(name).pipe(
              Effect.flatMap((info) =>
                info.status === "suspended" ? rejected("internal_error") : Effect.void,
              ),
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

              if (!source) return rejected("not_found");

              if (!org.checkpoints.includes(`${name}/${checkpoint}`))
                return rejected("checkpoint_not_found");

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

        /** A cluster grant this credential may see: both its Sprites inside the prefix. */
        const ownsGrant = (grant: ServiceGrant) =>
          grant.source !== null &&
          grant.target !== null &&
          allowsSpriteName(policy, grant.source) &&
          allowsSpriteName(policy, grant.target);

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
          create: (name, labels, options) => record(name, sdk.create(name, labels, options)),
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
          listGrants: (scope) =>
            scope.scope === "org"
              ? sdk.listGrants(scope)
              : sdk.listGrants(scope).pipe(Effect.map((grants) => grants.filter(ownsGrant))),
          deleteGrant: (grant) =>
            Effect.gen(function* () {
              if (grant.scope === "cluster") {
                if (grant.cluster === null) return yield* new SpritesError({ reason: "invalid" });

                const listed = yield* sdk.listGrants({ scope: "cluster", cluster: grant.cluster });

                const found = listed.find(
                  (each) => each.id === grant.id && each.service === grant.service,
                );

                if (found === undefined || !ownsGrant(found))
                  return yield* new SpritesError({ reason: "prefix" });
              }

              yield* sdk.deleteGrant(grant);
            }),
        });
      }),
    );

  /** Production: the credential's prefix over the Sprites API with its token. */
  static readonly layer = (credential: RestrictedCredential) =>
    Sprites.layerWithSdk(credential).pipe(Layer.provide(SpritesSdk.layer(credential.token)));
}
