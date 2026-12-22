import { Clock, Context, Duration, Effect, Layer, Option, Ref, Schema, Semaphore } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

/** A repository the User can create a Project from. */
export interface GitHubRepository {
  readonly fullName: string;
  /** Credential-free `https://github.com/<owner>/<repo>`. */
  readonly url: string;
  readonly private: boolean;
  readonly defaultBranch: string;
}

/** The repository list is unavailable. Credential-safe: no gateway response body. */
export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export interface GitHubRepositoriesInterface {
  /**
   * Every repository the User's account can reach (owned, collaborator, organization member),
   * most recently updated first. Cached briefly; a failed refresh serves the last good list.
   */
  readonly list: Effect.Effect<readonly GitHubRepository[], GitHubError>;
}

/** GitHub REST `GET /user/repos`, the fields the picker shows. */
const UserRepos = Schema.Array(
  Schema.Struct({
    full_name: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/),
    ),
    private: Schema.Boolean,
    default_branch: Schema.String,
  }),
);

/** The Sprite runtime's Connector list: `GET /v1/gateway/list?provider=github`, the fields used. */
const GatewayList = Schema.Struct({
  connections: Schema.Array(
    Schema.Struct({
      provider: Schema.String,
      gateway_base_url: Schema.String,
    }),
  ),
});

/** Where a Sprite finds the Connectors its access policies admit. */
export const SPRITE_GATEWAY_LIST = "http://sprite.internal/v1/gateway/list";

const PER_PAGE = 100;

/** How long a fetched list is served before the next call refreshes it. */
const DEFAULT_TTL = Duration.seconds(60);

const unavailable = new GitHubError({
  reason: "GitHub repositories are unavailable; check the Brain's GitHub Connector",
});

/**
 * The page number of a GitHub `Link` header's `rel="next"`, or undefined on the last page.
 * Only the number is used: the gateway passes GitHub's own `api.github.com` URLs through.
 */
export function nextPage(link: string | undefined): number | undefined {
  const next = link
    ?.split(",")
    .find((part) => /;\s*rel="?next"?/.test(part))
    ?.match(/<([^>]+)>/)?.[1];

  if (next === undefined) return undefined;

  const page = Number(URL.parse(next)?.searchParams.get("page"));

  return Number.isSafeInteger(page) && page > 0 ? page : undefined;
}

export interface GitHubRepositoriesOptions {
  /** How long a fetched list is served before refreshing; 60 s by default. */
  readonly ttl?: Duration.Input;
}

/**
 * The list through the Connector gateway that `gateway` resolves, cached for `ttl`. The gateway
 * is resolved on the first refresh and kept once it succeeds, so a failed discovery is retried.
 */
const make = Effect.fn("GitHubRepositories.make")(function* (
  gateway: Effect.Effect<string, GitHubError, HttpClient.HttpClient>,
  options: GitHubRepositoriesOptions,
) {
  const client = yield* HttpClient.HttpClient;
  const ttl = Duration.toMillis(options.ttl ?? DEFAULT_TTL);
  const resolved = yield* Ref.make<Option.Option<string>>(Option.none());

  const last = yield* Ref.make<
    Option.Option<{ readonly at: number; readonly repositories: readonly GitHubRepository[] }>
  >(Option.none());

  // One refresh at a time: concurrent callers wait for it and then read the cache.
  const refreshing = yield* Semaphore.make(1);

  const base = Effect.gen(function* () {
    const known = yield* Ref.get(resolved);

    if (Option.isSome(known)) return known.value;

    const url = (yield* gateway.pipe(Effect.provideService(HttpClient.HttpClient, client))).replace(
      /\/+$/,
      "",
    );

    yield* Ref.set(resolved, Option.some(url));

    return url;
  });

  const page = (url: string, number: number) =>
    HttpClientRequest.get(`${url}/user/repos`).pipe(
      HttpClientRequest.setUrlParams({
        affiliation: "owner,collaborator,organization_member",
        sort: "updated",
        per_page: String(PER_PAGE),
        page: String(number),
      }),
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
      client.execute,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) =>
        HttpClientResponse.schemaBodyJson(UserRepos)(response).pipe(
          Effect.map((repos) => ({ repos, next: nextPage(response.headers["link"]) })),
        ),
      ),
      Effect.timeout("30 seconds"),
      Effect.mapError(() => unavailable),
    );

  const fetchAll = Effect.gen(function* () {
    const url = yield* base;
    const repositories: GitHubRepository[] = [];
    let number: number | undefined = 1;

    while (number !== undefined) {
      const current: number = number;
      const { repos, next } = yield* page(url, current);

      for (const repo of repos)
        repositories.push({
          fullName: repo.full_name,
          url: `https://github.com/${repo.full_name}`,
          private: repo.private,
          defaultBranch: repo.default_branch,
        });

      // A next page that does not advance would loop forever.
      number = next !== undefined && next > current ? next : undefined;
    }

    return repositories;
  });

  const list = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(last);

    if (Option.isSome(cached) && now - cached.value.at < ttl) return cached.value.repositories;

    return yield* fetchAll.pipe(
      Effect.tap((repositories) => Ref.set(last, Option.some({ at: now, repositories }))),
      Effect.catch((error) =>
        Option.isSome(cached)
          ? Effect.logWarning("GitHub repository refresh failed; serving the last good list", {
              reason: error.reason,
            }).pipe(Effect.as(cached.value.repositories))
          : Effect.fail(error),
      ),
    );
  });

  return GitHubRepositories.of({ list: refreshing.withPermit(list) });
});

/** The first GitHub Connector this Sprite may use, from the runtime's gateway list. */
export const discoverGitHubGateway = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;

  const list = yield* HttpClientRequest.get(SPRITE_GATEWAY_LIST).pipe(
    HttpClientRequest.setUrlParams({ provider: "github" }),
    HttpClientRequest.acceptJson,
    client.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(GatewayList)),
    Effect.timeout("30 seconds"),
    Effect.mapError(
      () =>
        new GitHubError({
          reason: "The Sprites gateway list is unavailable; cannot find a GitHub Connector",
        }),
    ),
  );

  const connection = list.connections.find((each) => each.provider === "github");

  if (connection === undefined)
    return yield* new GitHubError({
      reason: "No GitHub Connector admits this Brain; grant it access in the Sprites dashboard",
    });

  return connection.gateway_base_url;
});

/** The repository picker's source. */
export class GitHubRepositories extends Context.Service<
  GitHubRepositories,
  GitHubRepositoriesInterface
>()("@remote-opencode/GitHubRepositories") {
  /**
   * Through a Sprites GitHub Connector: `gateway` is its `gateway_base_url`
   * (`http://sprite.internal/v1/gateway/github/<connection>`). The request carries no
   * Authorization header; the gateway attaches the Connector's credential, which never
   * reaches the Brain.
   */
  static readonly layer = (gateway: string, options: GitHubRepositoriesOptions = {}) =>
    Layer.effect(GitHubRepositories, make(Effect.succeed(gateway), options));

  /**
   * As `layer`, with the gateway discovered from the Sprite runtime's Connector list
   * (`SPRITE_GATEWAY_LIST`): the first GitHub connection whose access policy admits this Sprite.
   */
  static readonly layerDiscovered = (options: GitHubRepositoriesOptions = {}) =>
    Layer.effect(GitHubRepositories, make(discoverGitHubGateway, options));

  /** A fixed list, for tests. */
  static readonly layerTest = (repositories: readonly GitHubRepository[]) =>
    Layer.succeed(
      GitHubRepositories,
      GitHubRepositories.of({ list: Effect.succeed(repositories) }),
    );

  /** No Connector configured: the picker says so; a URL can still be entered. */
  static readonly layerUnavailable = Layer.succeed(
    GitHubRepositories,
    GitHubRepositories.of({
      list: Effect.fail(
        new GitHubError({ reason: "No GitHub Connector is configured (BRAIN_GITHUB_GATEWAY)" }),
      ),
    }),
  );
}
