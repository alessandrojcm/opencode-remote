import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { TOKEN_RENEW_DAYS } from "../../infra/brain.ts";

/**
 * Only what a workflow run would not reveal by failing: who holds a secret or identity, and what
 * the gates in front of main and production trust. Don't restate a workflow's other settings here.
 */

interface Step {
  readonly run?: string;
}

interface Job {
  readonly name?: string;
  readonly needs?: string | readonly string[];
  readonly if?: string;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly steps: readonly Step[];
}

interface Workflow {
  readonly on: { readonly schedule?: readonly { readonly cron: string }[] };
  readonly jobs: Readonly<Record<string, Job>>;
}

const read = (file: string): Workflow => parse(readFileSync(`.github/workflows/${file}`, "utf8"));

const jobs = readdirSync(".github/workflows").flatMap((file) =>
  Object.entries(read(file).jobs).map(([key, job]) => ({ id: `${file}:${key}`, key, job })),
);

test("only check.yml reports a check run named verify, and only when every part passed", () => {
  const reporters = jobs.flatMap(({ id, key, job }) =>
    (job.name ?? key) === "verify" ? [id] : [],
  );

  const verify = read("check.yml").jobs["verify"];

  expect(reporters).toEqual(["check.yml:verify"]);
  expect(verify?.needs).toEqual(["static", "test"]);
  // Without it a failed part skips `verify`, and GitHub counts a skipped required check as passed.
  expect(verify?.if).toBe("always()");
});

test("only the deploy step sees repository secrets", () => {
  // GITHUB_TOKEN is the job's own token, scoped by its permissions, not a stored secret.
  const secret = /secrets\.(?!GITHUB_TOKEN\b)/;

  const holders = jobs.flatMap(({ id, job }) =>
    job.steps.flatMap((step) => (secret.test(JSON.stringify(step)) ? [[id, step.run]] : [])),
  );

  expect(holders).toEqual([
    ["deploy-brain.yml:deploy", expect.stringContaining("pnpm exec alchemy deploy")],
  ]);

  for (const { id, job } of jobs)
    expect(JSON.stringify({ ...job, steps: [] }), id).not.toMatch(secret);
});

test("only the fs agent publish job can mint npm's OIDC identity", () => {
  const minters = jobs.flatMap(({ id, job }) => (job.permissions?.["id-token"] ? [id] : []));

  expect(minters).toEqual(["fs-agent-release.yml:publish"]);
});

test("dispatch inputs reach scripts only through the environment", () => {
  for (const { id, job } of jobs)
    for (const step of job.steps)
      expect(step.run ?? "", id).not.toMatch(/\$\{\{\s*(?:github\.event\.)?inputs\./);
});

test("a pin bump reports verify and moves main only after check.yml passed on it", () => {
  const steps = read("update-pins.yml").jobs["bump"]?.steps ?? [];

  const order = ["gh run watch", "context=verify", "git push origin HEAD:main"].map((run) =>
    steps.findIndex((step) => step.run?.includes(run)),
  );

  expect(order).not.toContain(-1);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(steps[order[0] ?? -1]?.run).toContain("--exit-status");
});

test("the monthly deploy renews Sprites tokens before their renewal window closes", () => {
  expect(read("deploy-brain.yml").on.schedule).toEqual([{ cron: "17 4 1 * *" }]);
  // Runs on the 1st are at most 31 days apart; GitHub can delay them by hours.
  expect(TOKEN_RENEW_DAYS).toBeGreaterThan(31 + 7);
});
