import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { TARGETS } from "../bump-pins.ts";

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly env?: Record<string, string>;
  readonly run?: string;
  readonly uses?: string;
}

describe("Update pins workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/update-pins.yml", "utf8"));
  const steps: Step[] = workflow.jobs.bump.steps;
  const index = (run: string) => steps.findIndex((step) => step.run?.includes(run));

  test("runs only on dispatch, on main, for the targets the bump script knows", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.on.workflow_dispatch.inputs.target.options).toEqual([...TARGETS]);
    expect(workflow.jobs.bump.if).toBe("github.ref == 'refs/heads/main'");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.bump.permissions).toEqual({
      contents: "write",
      actions: "write",
      statuses: "write",
    });
  });

  test("main moves only after check.yml's verify passes on the bump's own commit", () => {
    const verify = steps[index("gh workflow run check.yml")];

    expect(index("node tooling/bump-pins.ts")).toBeLessThan(index("pnpm install --lockfile-only"));
    expect(index("pnpm install --lockfile-only")).toBeLessThan(index('HEAD:refs/heads/$branch"'));
    expect(index('HEAD:refs/heads/$branch"')).toBeLessThan(index("gh workflow run check.yml"));
    expect(verify?.run).toContain('select(.headSha == \\"$SHA\\")');
    expect(verify?.run).toContain('gh run watch "$run" --repo "$GITHUB_REPOSITORY" --exit-status');
    expect(index("gh workflow run check.yml")).toBeLessThan(index("/statuses/$SHA"));
    // A workflow_dispatch run's checks never satisfy required checks; the status does.
    expect(steps[index("/statuses/$SHA")]?.run).toContain("-f state=success -f context=verify");
    expect(index("/statuses/$SHA")).toBeLessThan(index("git push origin HEAD:main"));
    expect(index("git push origin HEAD:main")).toBeLessThan(
      index("gh workflow run deploy-brain.yml"),
    );
    // check.yml is the only workflow that reports `verify`; this one never runs it itself.
    expect(index("pnpm run verify")).toBe(-1);
  });

  test("the bump branch is removed even when verification fails", () => {
    expect(steps[index('git push origin --delete "$BRANCH"')]?.if).toBe(
      "always() && steps.branch.outputs.name != ''",
    );
  });

  test("deploys only an OpenCode bump", () => {
    expect(steps[index("gh workflow run deploy-brain.yml")]?.if).toBe(
      "steps.diff.outputs.changed == 'true' && inputs.target == 'opencode'",
    );
  });

  test("inputs reach scripts only through the environment", () => {
    for (const step of steps) expect(step.run ?? "").not.toContain("${{");
  });

  test("bumps serialize without cancelling", () => {
    expect(workflow.concurrency).toEqual({ group: "update-pins", "cancel-in-progress": false });
  });
});
