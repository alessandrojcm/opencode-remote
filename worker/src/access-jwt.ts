import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  HashMap,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect";
import { HttpClient } from "effect/http";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JWK } from "jose";
import { manualRedirectHttpClient } from "./http.ts";

export class AuthUnconfigured extends Schema.TaggedError<AuthUnconfigured>()(
  "AuthUnconfigured",
  {},
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

const LocalKeys = Schema.Struct({
  keys: Schema.NonEmptyArray(
    Schema.Struct({
      kty: Schema.Literal("OKP"),
      crv: Schema.Literal("Ed25519"),
      x: Schema.NonEmptyString,
      kid: Schema.optional(Schema.String),
      alg: Schema.optional(Schema.Literal("EdDSA")),
      use: Schema.optional(Schema.Literal("sig")),
    }),
  ),
});

const AccessCertificates = Schema.Struct({
  keys: Schema.NonEmptyArray(
    Schema.Struct({
      kty: Schema.Literal("RSA"),
      n: Schema.NonEmptyString,
      e: Schema.NonEmptyString,
      kid: Schema.NonEmptyString,
      alg: Schema.optional(Schema.Literal("RS256")),
      use: Schema.optional(Schema.Literal("sig")),
    }),
  ),
});

export type AccessPublicKey = (typeof AccessCertificates.Type)["keys"][number];

/** How long a team's fetched public keys are trusted without asking Access again. */
export const ACCESS_KEYS_FRESH_FOR = Duration.hours(1);

/**
 * An unknown key ID refetches keys only when they are at least this old, and a failed refresh is
 * retried no sooner than this, so forged IDs or an Access outage cannot drive fetches.
 */
export const ACCESS_KEYS_REFRESH_AFTER = Duration.minutes(1);

/** One certificate fetch's limit; also how long a refresh claim stays valid without settling. */
const ACCESS_KEYS_FETCH_TIMEOUT = Duration.seconds(10);

/** How often a request waiting for another request's refresh re-reads the completed keys. */
const ACCESS_KEYS_POLL_EVERY = Duration.millis(25);

/** Distinct Access teams whose keys one isolate keeps; production configures one. */
const ACCESS_KEYS_CAPACITY = 4;

interface AccessKeySet {
  readonly keys: readonly AccessPublicKey[];
  readonly fetchedAt: number;
}

/** A refresh one request claimed for an unknown key ID; others wait for its completed keys. */
interface Refresh {
  readonly startedAt: number;
  readonly failed: boolean;
}

/** Only completed public key data and claim timestamps: no pending fetch, fiber or promise. */
interface TeamKeys {
  readonly set?: AccessKeySet;
  readonly refresh?: Refresh;
}

/** Each team's entry with its write order, so eviction never depends on clock values. */
interface Teams {
  readonly written: number;
  readonly entries: HashMap.HashMap<string, TeamKeys & { readonly written: number }>;
}

const team = (teams: Teams, issuer: string) =>
  Option.getOrUndefined(HashMap.get(teams.entries, issuer));

/** Sets one team's entry, evicting the least recently written team beyond capacity. */
const put = (teams: Teams, issuer: string, entry: TeamKeys): Teams => {
  const written = teams.written + 1;
  let entries = HashMap.set(teams.entries, issuer, { ...entry, written });

  while (HashMap.size(entries) > ACCESS_KEYS_CAPACITY) {
    const [oldest] = HashMap.toEntries(entries).reduce((left, right) =>
      right[1].written < left[1].written ? right : left,
    );

    entries = HashMap.remove(entries, oldest);
  }

  return { written, entries };
};

/** Keeps the newest completed set; settles the refresh that fetched it. */
const stored =
  (issuer: string, set: AccessKeySet, refreshStartedAt?: number) =>
  (teams: Teams): Teams => {
    const current = team(teams, issuer);
    const newer = !current?.set || set.fetchedAt >= current.set.fetchedAt;

    const settles =
      refreshStartedAt !== undefined && current?.refresh?.startedAt === refreshStartedAt;

    return put(teams, issuer, {
      set: newer ? set : current.set,
      refresh: settles ? undefined : current?.refresh,
    });
  };

/** Releases (cancelled) or marks failed (cooldown) the refresh this request claimed. */
const settled =
  (issuer: string, startedAt: number, failed: boolean) =>
  (teams: Teams): Teams => {
    const current = team(teams, issuer);

    if (current?.refresh?.startedAt !== startedAt) return teams;

    return put(teams, issuer, { ...current, refresh: failed ? { startedAt, failed } : undefined });
  };

type Claim = Data.TaggedEnum<{
  Updated: { readonly set: AccessKeySet };
  Wait: {};
  Failed: {};
  Fetch: {};
}>;

const Claim = Data.taggedEnum<Claim>();

/** Atomically: use newer completed keys, wait for a live claim, honour a failure, or claim. */
const claimRefresh =
  (issuer: string, seen: AccessKeySet, now: number) =>
  (teams: Teams): [Claim, Teams] => {
    const current = team(teams, issuer);

    if (current?.set && current.set.fetchedAt > seen.fetchedAt)
      return [Claim.Updated({ set: current.set }), teams];
    const refresh = current?.refresh;

    if (
      refresh &&
      !refresh.failed &&
      now - refresh.startedAt < Duration.toMillis(ACCESS_KEYS_FETCH_TIMEOUT)
    )
      return [Claim.Wait(), teams];

    if (refresh?.failed && now - refresh.startedAt < Duration.toMillis(ACCESS_KEYS_REFRESH_AFTER))
      return [Claim.Failed(), teams];

    return [
      Claim.Fetch(),
      put(teams, issuer, { set: current?.set, refresh: { startedAt: now, failed: false } }),
    ];
  };

export interface AccessKeysInterface {
  /**
   * The team's public signing keys, refreshed once when `kid` is not among keys fetched more
   * than `ACCESS_KEYS_REFRESH_AFTER` ago. Holds only public keys, never assertions or decisions.
   */
  readonly forKey: (
    issuer: string,
    kid: string,
  ) => Effect.Effect<readonly AccessPublicKey[], AuthUnconfigured>;
}

/**
 * Cloudflare Access public keys per team issuer for the life of the isolate. The composition
 * root builds it once; per-request `AccessJwt` Layers read it. Only completed key data is shared:
 * every fetch, timeout and wait runs in the request that needs it.
 */
export class AccessKeys extends Context.Service<AccessKeys, AccessKeysInterface>()(
  "@remote-opencode/AccessKeys",
) {
  static readonly layerHttp = Layer.effect(
    AccessKeys,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const teams = yield* Ref.make<Teams>({ written: 0, entries: HashMap.empty() });

      const fetchKeys = Effect.fn("AccessKeys.fetch")(
        function* (issuer: string) {
          const response = yield* http.get(`${issuer}/cdn-cgi/access/certs`);

          if (response.status !== 200) return yield* new AuthUnconfigured();

          const { keys } = yield* Schema.decodeUnknownEffect(AccessCertificates)(
            yield* response.json,
          );

          return { keys, fetchedAt: yield* Clock.currentTimeMillis } satisfies AccessKeySet;
        },
        Effect.timeout(ACCESS_KEYS_FETCH_TIMEOUT),
        Effect.mapError(() => new AuthUnconfigured()),
      );

      /** Missing or stale keys: this request fetches them itself. Failures are not stored. */
      const load = Effect.fn("AccessKeys.load")(function* (issuer: string) {
        const set = yield* fetchKeys(issuer);
        yield* Ref.update(teams, stored(issuer, set));

        return set;
      });

      /** Unknown key ID: one request refetches; the rest poll for its completed keys. */
      const refresh = Effect.fn("AccessKeys.refresh")(function* (
        issuer: string,
        seen: AccessKeySet,
      ) {
        const deadline =
          (yield* Clock.currentTimeMillis) +
          Duration.toMillis(ACCESS_KEYS_FETCH_TIMEOUT) +
          Duration.toMillis(ACCESS_KEYS_POLL_EVERY);

        for (;;) {
          const now = yield* Clock.currentTimeMillis;

          if (now > deadline) return yield* new AuthUnconfigured();
          const claim = yield* Ref.modify(teams, claimRefresh(issuer, seen, now));

          const outcome = yield* Claim.$match(claim, {
            Updated: ({ set }) => Effect.succeedSome(set),
            Failed: () => Effect.fail(new AuthUnconfigured()),
            Wait: () => Effect.as(Effect.sleep(ACCESS_KEYS_POLL_EVERY), Option.none()),
            Fetch: () =>
              fetchKeys(issuer).pipe(
                Effect.tap((set) => Ref.update(teams, stored(issuer, set, now))),
                Effect.onExit((exit) =>
                  Exit.isSuccess(exit)
                    ? Effect.void
                    : Ref.update(teams, settled(issuer, now, !Exit.hasInterrupts(exit))),
                ),
                Effect.map(Option.some),
              ),
          });

          if (Option.isSome(outcome)) return outcome.value;
        }
      });

      return AccessKeys.of({
        forKey: Effect.fn("AccessKeys.forKey")(function* (issuer, kid) {
          const now = yield* Clock.currentTimeMillis;
          const set = team(yield* Ref.get(teams), issuer)?.set;

          if (!set || now - set.fetchedAt >= Duration.toMillis(ACCESS_KEYS_FRESH_FOR))
            return (yield* load(issuer)).keys;

          if (
            set.keys.some((key) => key.kid === kid) ||
            now - set.fetchedAt < Duration.toMillis(ACCESS_KEYS_REFRESH_AFTER)
          )
            return set.keys;

          return (yield* refresh(issuer, set)).keys;
        }),
      });
    }),
  );

  static readonly layer = AccessKeys.layerHttp.pipe(Layer.provide(manualRedirectHttpClient));
}

export interface AccessJwtVerifier {
  readonly verify: (assertion: string) => Effect.Effect<void, Unauthorized | AuthUnconfigured>;
}

const verifySignature = Effect.fn("AccessJwt.verifySignature")(function* (
  assertion: string,
  keys: readonly JWK[],
  options: { readonly issuer: string; readonly audience: string; readonly algorithm: string },
) {
  yield* Effect.tryPromise({
    try: () =>
      jwtVerify(assertion, createLocalJWKSet({ keys: [...keys] }), {
        issuer: options.issuer,
        audience: options.audience,
        algorithms: [options.algorithm],
        requiredClaims: ["exp", "iat", "sub"],
      }),
    catch: () => new Unauthorized(),
  });
});

/** Signature, issuer, audience and required expiry are verified in both implementations. */
export class AccessJwt extends Context.Service<AccessJwt, AccessJwtVerifier>()(
  "@remote-opencode/AccessJwt",
) {
  /** Production: RS256 against this team's Access keys from the isolate's `AccessKeys`. */
  static readonly layer = (issuer: string, audience: string) =>
    Layer.effect(
      AccessJwt,
      Effect.gen(function* () {
        const accessKeys = yield* AccessKeys;
        const origin = URL.parse(issuer);

        const configured =
          origin?.protocol === "https:" &&
          origin.hostname.endsWith(".cloudflareaccess.com") &&
          origin.origin === issuer &&
          !!audience;

        return AccessJwt.of({
          verify: Effect.fn("AccessJwt.verify")(function* (assertion) {
            if (!configured) return yield* new AuthUnconfigured();

            if (!assertion) return yield* new Unauthorized();

            const { kid } = yield* Effect.try({
              try: () => decodeProtectedHeader(assertion),
              catch: () => new Unauthorized(),
            });

            if (!kid) return yield* new Unauthorized();
            const keys = yield* accessKeys.forKey(issuer, kid);
            yield* verifySignature(assertion, keys, { issuer, audience, algorithm: "RS256" });
          }),
        });
      }),
    );

  /** Test-signed JWTs only. The composition root restricts this Layer to local loopback requests. */
  static readonly layerLocal = (issuer: string, audience: string, publicKeys: string) =>
    Layer.succeed(
      AccessJwt,
      AccessJwt.of({
        verify: Effect.fn("AccessJwt.verifyLocal")(function* (assertion) {
          if (!issuer || !audience) return yield* new AuthUnconfigured();

          const jwks = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(LocalKeys))(
            publicKeys,
          ).pipe(Effect.mapError(() => new AuthUnconfigured()));

          yield* verifySignature(assertion, jwks.keys, { issuer, audience, algorithm: "EdDSA" });
        }),
      }),
    );
}
