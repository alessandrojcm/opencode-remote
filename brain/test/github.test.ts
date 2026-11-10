import { Effect, Layer, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, test } from "vite-plus/test";
import { GitHubRepositories, type GitHubRepository } from "../src/lifecycle/github.ts";

const GATEWAY = "https://api.sprites.dev/v1/gateway/github/conn";

const repository: GitHubRepository = {
  fullName: "o/app",
  url: "https://github.com/o/app",
  private: true,
  defaultBranch: "main",
};

/** What the gateway was asked, and the GitHub REST answer it gives. */
function gateway(response: Response) {
  const requests: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));

    return response.clone();
  };

  return {
    requests,
    layer: GitHubRepositories.layer(GATEWAY).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
    ),
  };
}

const list = (layer: Layer.Layer<GitHubRepositories>) =>
  Effect.runPromise(
    Effect.flatMap(GitHubRepositories, (github) => github.list).pipe(
      Effect.result,
      Effect.provide(layer),
    ),
  );

const restBody = JSON.stringify([
  { full_name: "o/app", private: true, default_branch: "main", owner: { login: "o" } },
]);

const contract: readonly [string, () => Layer.Layer<GitHubRepositories>][] = [
  [
    "layer",
    () =>
      gateway(new Response(restBody, { headers: { "content-type": "application/json" } })).layer,
  ],
  ["layerTest", () => GitHubRepositories.layerTest([repository])],
];

describe.each(contract)("GitHubRepositories.%s", (_, layer) => {
  test("lists repositories as credential-free GitHub URLs", async () => {
    const result = await list(layer());

    expect(Result.isSuccess(result) ? result.success : result.failure).toEqual([repository]);
  });
});

describe("GitHubRepositories.layer", () => {
  test("asks the Connector gateway without credentials", async () => {
    const { requests, layer } = gateway(new Response(restBody));

    await list(layer);

    const [request] = requests;
    const url = new URL(request?.url ?? "");

    expect(`${url.origin}${url.pathname}`).toBe(`${GATEWAY}/user/repos`);
    expect(url.searchParams.get("per_page")).toBe("100");
    expect(request?.headers.get("authorization")).toBeNull();
  });

  test("a refused Connector is a credential-safe error", async () => {
    const { layer } = gateway(
      new Response('{"error":"connection denies all sprites by default"}', { status: 403 }),
    );

    const result = await list(layer);

    expect(Result.isFailure(result) ? result.failure.reason : undefined).toBe(
      "GitHub repositories are unavailable; check the Brain's GitHub Connector",
    );
  });
});
