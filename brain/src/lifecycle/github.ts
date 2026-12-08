import { Context, Effect, Layer, Schema } from "effect";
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
  /** The User's repositories, most recently updated first (one page of 100). */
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

/** The repository picker's source. */
export class GitHubRepositories extends Context.Service<
  GitHubRepositories,
  GitHubRepositoriesInterface
>()("@remote-opencode/GitHubRepositories") {
  /**
   * Through the Brain's Sprites GitHub Connector: `gateway` is its `gateway_base_url`
   * (`https://api.sprites.dev/v1/gateway/github/<connection>`). The request carries no
   * Authorization header; the gateway attaches the Connector's credential, which never
   * reaches the Brain.
   */
  static readonly layer = (gateway: string) =>
    Layer.effect(
      GitHubRepositories,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;

        return GitHubRepositories.of({
          list: HttpClientRequest.get(`${gateway.replace(/\/+$/, "")}/user/repos`).pipe(
            HttpClientRequest.setUrlParams({ per_page: "100", sort: "updated" }),
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
            client.execute,
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap(HttpClientResponse.schemaBodyJson(UserRepos)),
            Effect.timeout("30 seconds"),
            Effect.map((repos) =>
              repos.map((repo) => ({
                fullName: repo.full_name,
                url: `https://github.com/${repo.full_name}`,
                private: repo.private,
                defaultBranch: repo.default_branch,
              })),
            ),
            Effect.mapError(
              () =>
                new GitHubError({
                  reason: "GitHub repositories are unavailable; check the Brain's GitHub Connector",
                }),
            ),
          ),
        });
      }),
    );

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
