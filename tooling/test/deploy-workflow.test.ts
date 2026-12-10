import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly env?: Record<string, string>;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, string>;
}

describe("dogfood deploy workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/deploy-dogfood.yml", "utf8"));
  const steps: Step[] = workflow.jobs.deploy.steps;
  const index = (run: string) => steps.findIndex((step) => step.run?.includes(run));

  test("runs after main's verification or on dispatch, never for pull requests", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["workflow_dispatch", "workflow_run"]);
    expect(workflow.on.workflow_run).toEqual({
      workflows: ["Verify product scaffold"],
      types: ["completed"],
      branches: ["main"],
    });
    expect(parse(readFileSync(".github/workflows/check.yml", "utf8")).name).toBe(
      "Verify product scaffold",
    );

    const gate: string = workflow.jobs.gate.if;

    for (const condition of [
      "github.ref == 'refs/heads/main'",
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      "github.event.workflow_run.head_branch == 'main'",
      "github.event.workflow_run.head_repository.full_name == github.repository",
    ])
      expect(gate).toContain(condition);
    expect(workflow.jobs.deploy.if).toContain("github.ref == 'refs/heads/main'");
    expect(JSON.stringify(workflow)).not.toContain("pull_request_target");
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  test("both jobs enter sprites-admin, and the deploy skips until it is configured", () => {
    expect(workflow.jobs.gate.environment).toBe("sprites-admin");
    expect(workflow.jobs.deploy.environment).toBe("sprites-admin");

    const configured = JSON.stringify(workflow.jobs.gate.steps);

    for (const input of [
      "vars.SPRITES_BRAIN != ''",
      "vars.DOGFOOD_ORG != ''",
      "secrets.DOGFOOD_OWNER != ''",
    ])
      expect(configured).toContain(input);
    expect(workflow.jobs.deploy.if).toContain("needs.gate.outputs.configured == 'true'");
  });

  test("deploys serialize without cancelling, at exactly the verified commit", () => {
    expect(workflow.concurrency).toEqual({ group: "deploy-dogfood", "cancel-in-progress": false });
    expect(JSON.stringify(workflow.jobs.gate)).toContain("github.event.workflow_run.head_sha");
    expect(steps.find((step) => step.uses === "actions/checkout@v6")?.with?.ref).toBe(
      "${{ needs.gate.outputs.sha }}",
    );
  });

  test("the root token only mints and revokes; revocation always runs last", () => {
    const withRoot = steps.filter((step) => step.env?.SPRITES2_ROOT_TOKEN);

    expect(withRoot.map((step) => step.run?.split("\n")[0])).toEqual([
      "node tooling/sprites-tokens.ts mint deploy",
      "node tooling/sprites-tokens.ts revoke deploy",
    ]);
    expect(steps.at(-1)?.run).toBe("node tooling/sprites-tokens.ts revoke deploy");
    expect(steps.at(-1)?.if).toBe("always()");
    expect(steps[index("mint deploy")]?.run).toContain("::add-mask::");
    expect(JSON.stringify(workflow.jobs.deploy.env)).not.toContain("secrets.");
  });

  test("the fs agent gate runs, with a bounded wait, before anything reaches the Brain", () => {
    const gate = steps[index("fs-agent:check-published")];

    expect(gate?.env?.FS_AGENT_PUBLISH_WAIT_MINUTES).toMatch(/^\d+$/);
    expect(gate?.if).toBeUndefined();
    expect(index("fs-agent:check-published")).toBeLessThan(index("mint deploy"));
    expect(index("mint deploy")).toBeLessThan(index("dogfood.ts deploy"));
  });

  test("no step sees the deploy token file until minting has written it", () => {
    const mint = index("mint deploy");
    const exported = 'echo "SPRITES_DEPLOY_TOKEN_FILE=$SPRITES_DEPLOY_TOKEN_FILE" >> "$GITHUB_ENV"';

    expect(workflow.jobs.deploy.env?.SPRITES_DEPLOY_TOKEN_FILE).toBeUndefined();
    steps.slice(0, mint).forEach((step) => {
      expect(JSON.stringify(step)).not.toContain("SPRITES_DEPLOY_TOKEN_FILE");
    });
    // Exported only after the mint command (under bash -e) succeeded.
    const lines = steps[mint]?.run?.trim().split("\n") ?? [];
    expect(lines[0]).toBe("node tooling/sprites-tokens.ts mint deploy");
    expect(lines.at(-1)).toBe(exported);
    // Revocation still runs when minting failed before exporting the path.
    expect(steps.at(-1)?.env?.SPRITES_DEPLOY_TOKEN_FILE).toBe(
      steps[mint]?.env?.SPRITES_DEPLOY_TOKEN_FILE,
    );
  });

  test("a failing digest or active-release read stops the job instead of recording an empty one", () => {
    for (const id of ["release", "replaced"]) {
      const run = steps.find((step) => step.id === id)?.run ?? "";

      expect(run).toMatch(/^\w+=\$\(node tooling\/dogfood\.ts \w+\)$/m);
      expect(run).not.toMatch(/echo "[^"]*\$\(/);
    }
  });

  test("a failed deploy or health check rolls back only the failed release, then fails", () => {
    const rollback = steps[index("dogfood.ts rollback")];
    const replaced = steps.findIndex((step) => step.id === "replaced");

    expect(index("dogfood.ts deploy")).toBeLessThan(index("sprites-tokens.ts health"));
    expect(rollback?.run).toContain("steps.release.outputs.digest");
    // The release active before the deploy, so reactivating it never rolls back further.
    expect(index("mint deploy")).toBeLessThan(replaced);
    expect(replaced).toBeLessThan(index("dogfood.ts deploy"));
    expect(rollback?.run).toContain('"${{ steps.replaced.outputs.digest }}"');
    expect(rollback?.if).toContain("failure()");
    expect(steps.find((step) => step.name === "Report the failed deploy")?.run).toContain("exit 1");
  });

  test("the Sprites CLI is pinned by version and checksum", () => {
    const install = steps.find((step) => step.env?.SPRITE_CLI_SHA256);

    expect(install?.env?.SPRITE_CLI_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(install?.run).toContain("sha256sum -c -");
  });
});
