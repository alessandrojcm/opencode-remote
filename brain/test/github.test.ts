import { Effect, Layer, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { describe, expect, test } from "vite-plus/test";
import {
  GitHubRepositories,
  nextPage,
  SPRITE_GATEWAY_LIST,
  type GitHubRepository,
} from "../src/lifecycle/github.ts";

const GATEWAY = "http://sprite.internal/v1/gateway/github/conn";

const repository: GitHubRepository = {
  fullName: "o/app",
  url: "https://github.com/o/app",
  private: true,
  defaultBranch: "main",
};

const rest = (fullName: string, isPrivate = false) => ({
  full_name: fullName,
  private: isPrivate,
  default_branch: "main",
  owner: { login: fullName.split("/")[0] },
});

/** GitHub's own `Link` header, which the gateway passes through unchanged. */
const link = (page: number, last: number) =>
  `<https://api.github.com/user/repos?per_page=100&page=${page}>; rel="next", <https://api.github.com/user/repos?per_page=100&page=${last}>; rel="last"`;

/** What the fake gateway answers: a `/user/repos` page or the Sprite's gateway list. */
type GatewayBody =
  | readonly ReturnType<typeof rest>[]
  | {
      readonly connections: readonly {
        readonly provider: string;
        readonly gateway_base_url: string;
      }[];
    };

const json = (body: GatewayBody, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...headers },
  });

/** A fake Sprites gateway: what it was asked, answered by `respond`. */
function gateway(respond: (request: Request) => Response) {
  const requests: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);

    requests.push(request);

    return respond(request);
  };

  const client = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.Fetch, fetch));

  return {
    requests,
    layer: GitHubRepositories.layer(GATEWAY).pipe(Layer.provide(client)),
    discovered: GitHubRepositories.layerDiscovered().pipe(Layer.provide(client)),
  };
}

const listed = Effect.flatMap(GitHubRepositories, (github) => github.list);

const list = (layer: Layer.Layer<GitHubRepositories>) =>
  Effect.runPromise(listed.pipe(Effect.result, Effect.provide(layer)));

/** Runs `effect` against `layer` under a TestClock, so the cache's 60 s can pass. */
const timed = <A, E>(
  layer: Layer.Layer<GitHubRepositories>,
  effect: Effect.Effect<A, E, GitHubRepositories>,
) => Effect.runPromise(effect.pipe(Effect.provide(layer), Effect.provide(TestClock.layer())));

const contract: readonly [string, () => Layer.Layer<GitHubRepositories>][] = [
  ["layer", () => gateway(() => json([rest("o/app", true)])).layer],
  ["layerTest", () => GitHubRepositories.layerTest([repository])],
];

describe.each(contract)("GitHubRepositories.%s", (_, layer) => {
  test("lists repositories as credential-free GitHub URLs", async () => {
    const result = await list(layer());

    expect(Result.isSuccess(result) ? result.success : result.failure).toEqual([repository]);
  });
});

describe("GitHubRepositories.layer", () => {
  test("asks the Connector gateway without credentials, for every affiliation", async () => {
    const { requests, layer } = gateway(() => json([rest("o/app")]));

    await list(layer);

    const [request] = requests;
    const url = new URL(request?.url ?? "");

    expect(`${url.origin}${url.pathname}`).toBe(`${GATEWAY}/user/repos`);
    expect(url.searchParams.get("per_page")).toBe("100");
    expect(url.searchParams.get("affiliation")).toBe("owner,collaborator,organization_member");
    expect(request?.headers.get("authorization")).toBeNull();
  });

  test("follows every page through the gateway, not GitHub's own next URL", async () => {
    const pages = [
      json([rest("o/a"), rest("o/b")], { link: link(2, 3) }),
      json([rest("o/c")], { link: link(3, 3) }),
      json([rest("o/d")]),
    ];

    const { requests, layer } = gateway(
      (request) => pages[Number(new URL(request.url).searchParams.get("page")) - 1] ?? json([]),
    );

    const result = await list(layer);

    expect(
      Result.isSuccess(result) ? result.success.map((each) => each.fullName) : result.failure,
    ).toEqual(["o/a", "o/b", "o/c", "o/d"]);
    expect(requests.map((request) => new URL(request.url).origin)).toEqual([
      "http://sprite.internal",
      "http://sprite.internal",
      "http://sprite.internal",
    ]);
  });

  test("serves a fetched list from the cache for 60 seconds", async () => {
    const { requests, layer } = gateway(() => json([rest("o/app")]));

    await timed(
      layer,
      Effect.gen(function* () {
        yield* listed;
        yield* TestClock.adjust("59 seconds");
        yield* listed;
      }),
    );

    expect(requests).toHaveLength(1);

    await timed(
      layer,
      Effect.gen(function* () {
        yield* listed;
        yield* TestClock.adjust("61 seconds");
        yield* listed;
      }),
    );

    expect(requests).toHaveLength(3);
  });

  test("a failed refresh serves the last good list", async () => {
    let failing = false;

    const { requests, layer } = gateway(() =>
      failing ? new Response("upstream down", { status: 502 }) : json([rest("o/app")]),
    );

    const [first, second] = await timed(
      layer,
      Effect.gen(function* () {
        const first = yield* listed;

        failing = true;
        yield* TestClock.adjust("61 seconds");

        return [first, yield* listed] as const;
      }),
    );

    expect(requests).toHaveLength(2);
    expect(second).toEqual(first);
  });

  test("a refused Connector with no earlier list is a credential-safe error", async () => {
    const { layer } = gateway(
      () => new Response('{"error":"connection denies all sprites by default"}', { status: 403 }),
    );

    const result = await list(layer);

    expect(Result.isFailure(result) ? result.failure.reason : undefined).toBe(
      "GitHub repositories are unavailable; check the Brain's GitHub Connector",
    );
  });
});

describe("GitHubRepositories.layerDiscovered", () => {
  const gatewayList = {
    connections: [
      { provider: "exa", gateway_base_url: "http://sprite.internal/v1/gateway/exa/x" },
      { provider: "github", gateway_base_url: GATEWAY },
    ],
  };

  test("finds the GitHub Connector in the Sprite's gateway list", async () => {
    const { requests, discovered } = gateway((request) =>
      request.url.startsWith(SPRITE_GATEWAY_LIST) ? json(gatewayList) : json([rest("o/app")]),
    );

    const result = await list(discovered);

    expect(Result.isSuccess(result) ? result.success.map((each) => each.url) : result).toEqual([
      "https://github.com/o/app",
    ]);
    expect(new URL(requests[0]?.url ?? "").searchParams.get("provider")).toBe("github");
    expect(requests[1]?.url).toMatch(new RegExp(`^${GATEWAY}/user/repos\\?`));
  });

  test("no admitted GitHub Connector says so", async () => {
    const { discovered } = gateway(() =>
      json({
        connections: gatewayList.connections.filter((each) => each.provider !== "github"),
      }),
    );

    const result = await list(discovered);

    expect(Result.isFailure(result) ? result.failure.reason : undefined).toMatch(
      /^No GitHub Connector admits this Brain/,
    );
  });
});

describe("nextPage", () => {
  test.each([
    [link(2, 3), 2],
    ['<https://api.github.com/user/repos?page=1>; rel="prev"', undefined],
    [undefined, undefined],
  ])("%s", (header, page) => {
    expect(nextPage(header)).toBe(page);
  });
});
