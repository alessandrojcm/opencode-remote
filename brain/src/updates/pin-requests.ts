import { Context, Effect, Layer, Option, Ref, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { discoverGitHubGateway, type GitHubError } from "../lifecycle/github.ts";
import { UpdateError } from "./claude-code.ts";

/** What `.github/workflows/update-pins.yml` can bump. */
export const PinTarget = Schema.Literals(["opencode", "claude-code"]);

export type PinTarget = typeof PinTarget.Type;

/** The workflow that bumps, verifies and pushes the pins (and deploys an OpenCode bump). */
export const UPDATE_PINS_WORKFLOW = "update-pins.yml";

/** The branch the workflow runs on and pushes to; the Deploy workflow deploys only its head. */
const BRANCH = "main";

export interface PinRequest {
  readonly target: PinTarget;
  /** An exact version or an npm dist-tag such as `latest`. */
  readonly version: string;
}

export interface PinRequestsInterface {
  /** Starts the pin workflow; returns the page listing its runs. */
  readonly request: (request: PinRequest) => Effect.Effect<{ readonly runs: string }, UpdateError>;
}

/** `owner/repo`, as GitHub's REST paths name it. */
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;

/** An exact version or a dist-tag; the workflow resolves and validates it again. */
const VERSION = /^(?:\d+\.\d+\.\d+|[a-z][a-z0-9-]*)$/;

const runsPage = (repository: string) =>
  `https://github.com/${repository}/actions/workflows/${UPDATE_PINS_WORKFLOW}`;

const make = Effect.fn("PinRequests.make")(function* (
  gateway: Effect.Effect<string, GitHubError, HttpClient.HttpClient>,
  repository: string,
) {
  const client = yield* HttpClient.HttpClient;
  const resolved = yield* Ref.make<Option.Option<string>>(Option.none());

  // Discovered once it succeeds, so a failed discovery is retried by the next request.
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

  const request = Effect.fn("PinRequests.request")(function* (input: PinRequest) {
    if (!REPOSITORY.test(repository))
      return yield* new UpdateError({ reason: `Invalid update repository ${repository}` });

    if (!VERSION.test(input.version))
      return yield* new UpdateError({
        reason: "Give an exact version (X.Y.Z) or an npm dist-tag such as latest",
      });

    const url = yield* base.pipe(
      Effect.mapError((error) => new UpdateError({ reason: error.reason })),
    );

    yield* HttpClientRequest.post(
      `${url}/repos/${repository}/actions/workflows/${UPDATE_PINS_WORKFLOW}/dispatches`,
    ).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
      HttpClientRequest.bodyJsonUnsafe({
        ref: BRANCH,
        inputs: { target: input.target, version: input.version },
      }),
      client.execute,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout("30 seconds"),
      Effect.mapError(
        () =>
          new UpdateError({
            reason: `GitHub refused to start ${UPDATE_PINS_WORKFLOW}; check that the Brain's GitHub Connector can run workflows on ${repository}`,
          }),
      ),
    );

    return { runs: runsPage(repository) };
  });

  return PinRequests.of({ request });
});

/** Requests to move a pinned version on the repository's main branch. */
export class PinRequests extends Context.Service<PinRequests, PinRequestsInterface>()(
  "@remote-opencode/PinRequests",
) {
  /**
   * Through a Sprites GitHub Connector's `gateway_base_url`: the gateway attaches the Connector's
   * credential, which never reaches the Brain.
   */
  static readonly layer = (gateway: string, repository: string) =>
    Layer.effect(PinRequests, make(Effect.succeed(gateway), repository));

  /** As `layer`, with the gateway discovered from the Sprite runtime's Connector list. */
  static readonly layerDiscovered = (repository: string) =>
    Layer.effect(PinRequests, make(discoverGitHubGateway, repository));

  /** Records each request in `requests`. */
  static readonly layerTest = (requests: Ref.Ref<readonly PinRequest[]>, repository: string) =>
    Layer.succeed(
      PinRequests,
      PinRequests.of({
        request: (input) =>
          VERSION.test(input.version)
            ? Ref.update(requests, (all) => [...all, input]).pipe(
                Effect.as({ runs: runsPage(repository) }),
              )
            : Effect.fail(
                new UpdateError({
                  reason: "Give an exact version (X.Y.Z) or an npm dist-tag such as latest",
                }),
              ),
      }),
    );

  /** No GitHub Connector: every request explains what is missing. */
  static readonly layerUnavailable = Layer.succeed(
    PinRequests,
    PinRequests.of({
      request: () =>
        Effect.fail(
          new UpdateError({
            reason: "No GitHub Connector is configured, so pins cannot be updated from the Brain",
          }),
        ),
    }),
  );
}
