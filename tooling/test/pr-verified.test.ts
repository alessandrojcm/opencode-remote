import { expect, test } from "vite-plus/test";
import { verifiedByPullRequest } from "../pr-verified.ts";

const sha = "a".repeat(40);
const head = "b".repeat(40);

interface Pull {
  readonly merge_commit_sha: string | null;
  readonly merged_at: string | null;
  readonly head: { readonly sha: string };
}

interface Run {
  readonly conclusion: string | null;
  readonly app: { readonly slug: string } | null;
}

function github(pulls: readonly Pull[], runs: readonly Run[], status = 200) {
  const requests: string[] = [];

  const fake: typeof fetch = async (input) => {
    const url = input instanceof Request ? input.url : input.toString();
    requests.push(url);

    const body = url.includes("/check-runs?")
      ? { total_count: runs.length, check_runs: runs }
      : pulls;

    return new Response(JSON.stringify(body), { status });
  };

  return { github: { repository: "owner/repo", token: "token", fetch: fake }, requests };
}

const pull: Pull = {
  merge_commit_sha: sha,
  merged_at: "2026-12-21T00:00:00Z",
  head: { sha: head },
};

const merged = [pull];

const passed: Run = { conclusion: "success", app: { slug: "github-actions" } };

test("a merge whose pull request head passed verify is verified", async () => {
  const { github: api, requests } = github(merged, [passed]);

  expect(await verifiedByPullRequest(api, sha)).toBe(true);
  expect(requests).toEqual([
    `https://api.github.com/repos/owner/repo/commits/${sha}/pulls`,
    `https://api.github.com/repos/owner/repo/commits/${head}/check-runs?check_name=verify`,
  ]);
});

test.each([
  ["no pull request", [], [passed]],
  ["an unmerged pull request", [{ ...pull, merged_at: null }], [passed]],
  ["a pull request merged as another commit", [{ ...pull, merge_commit_sha: head }], [passed]],
  ["no verify check run", merged, []],
  ["a failed verify", merged, [{ ...passed, conclusion: "failure" }]],
  ["a verify still running", merged, [{ ...passed, conclusion: null }]],
  ["a verify from another app", merged, [{ ...passed, app: { slug: "impostor" } }]],
])("%s is not verified", async (_case, pulls, runs) => {
  expect(await verifiedByPullRequest(github(pulls, runs).github, sha)).toBe(false);
});

test("an API failure fails the gate instead of choosing a path", async () => {
  await expect(verifiedByPullRequest(github(merged, [passed], 403).github, sha)).rejects.toThrow(
    "returned 403",
  );
});
