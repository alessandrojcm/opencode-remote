import { appendFileSync } from "node:fs";
import { Schema } from "effect";

/**
 * Whether a commit on main is the merge of a pull request whose head passed check.yml's
 * `verify`. The Deploy and fs agent release workflows skip a full `pnpm run verify` only then;
 * a direct push, or a merge whose check was bypassed or failed, is verified again.
 *
 * Only check.yml reports a check run named `verify` (pinned in tooling/test/deploy-workflow.test.ts).
 */

const Pulls = Schema.Array(
  Schema.Struct({
    merge_commit_sha: Schema.NullOr(Schema.String),
    merged_at: Schema.NullOr(Schema.String),
    head: Schema.Struct({ sha: Schema.String }),
  }),
);

const CheckRuns = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      conclusion: Schema.NullOr(Schema.String),
      app: Schema.NullOr(Schema.Struct({ slug: Schema.String })),
    }),
  ),
});

export interface GitHub {
  readonly repository: string;
  readonly token: string;
  readonly fetch?: typeof fetch;
}

async function api<S extends Schema.Decoder<unknown>>(
  github: GitHub,
  path: string,
  schema: S,
): Promise<S["Type"]> {
  const response = await (github.fetch ?? fetch)(
    `https://api.github.com/repos/${github.repository}${path}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${github.token}`,
        "x-github-api-version": "2022-11-28",
      },
    },
  );

  // An API failure fails the job rather than passing for "not verified" or "verified".
  if (!response.ok) throw new Error(`GitHub API ${path} returned ${response.status}`);

  return Schema.decodeUnknownSync(schema)(await response.json());
}

export async function verifiedByPullRequest(github: GitHub, sha: string): Promise<boolean> {
  const pulls = await api(github, `/commits/${sha}/pulls`, Pulls);

  const merged = pulls.find((pull) => pull.merge_commit_sha === sha && pull.merged_at !== null);

  if (merged === undefined) return false;

  const runs = await api(
    github,
    `/commits/${merged.head.sha}/check-runs?check_name=verify`,
    CheckRuns,
  );

  return runs.check_runs.some(
    (run) => run.app?.slug === "github-actions" && run.conclusion === "success",
  );
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, GH_TOKEN, SHA, GITHUB_OUTPUT } = process.env;

  if (!GITHUB_REPOSITORY || !GH_TOKEN || !SHA || !GITHUB_OUTPUT)
    throw new Error("GITHUB_REPOSITORY, GH_TOKEN, SHA and GITHUB_OUTPUT are required");

  const verified = await verifiedByPullRequest(
    { repository: GITHUB_REPOSITORY, token: GH_TOKEN },
    SHA,
  );

  appendFileSync(GITHUB_OUTPUT, `verified=${verified}\n`);
  console.log(`::notice::${SHA} verified by its pull request: ${verified}`);
}
