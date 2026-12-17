import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { TOKEN_RENEW_DAYS } from "../../infra/brain.ts";

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly env?: Record<string, string>;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, string>;
}

describe("Deploy workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/deploy-brain.yml", "utf8"));
  const steps: Step[] = workflow.jobs.deploy.steps;
  const index = (run: string) => steps.findIndex((step) => step.run?.includes(run));
  const deploy = steps[index("alchemy deploy")];

  test("runs after main's verification, monthly or on dispatch, never for pull requests", () => {
    expect(Object.keys(workflow.on).sort()).toEqual([
      "schedule",
      "workflow_dispatch",
      "workflow_run",
    ]);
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
      "github.event_name == 'schedule'",
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      "github.event.workflow_run.head_branch == 'main'",
      "github.event.workflow_run.head_repository.full_name == github.repository",
    ])
      expect(gate).toContain(condition);
    expect(workflow.jobs.deploy.if).toContain("github.ref == 'refs/heads/main'");
    expect(JSON.stringify(workflow)).not.toContain("pull_request");
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  test("the monthly run renews Sprites tokens before their renewal window closes", () => {
    expect(workflow.on.schedule).toEqual([{ cron: "17 4 1 * *" }]);
    // Runs on the 1st are at most 31 days apart; GitHub can delay them by hours.
    expect(TOKEN_RENEW_DAYS).toBeGreaterThan(31 + 7);
    expect(existsSync(".github/workflows/sprites-token-rotation.yml")).toBe(false);
  });

  test("both jobs enter sprites-admin, and the deploy skips until it is configured", () => {
    expect(workflow.jobs.gate.environment).toBe("sprites-admin");
    expect(workflow.jobs.deploy.environment).toBe("sprites-admin");

    const configured = JSON.stringify(workflow.jobs.gate.steps);

    for (const input of [
      "secrets.SPRITES2_ROOT_TOKEN != ''",
      "secrets.CLOUDFLARE_API_TOKEN != ''",
      "vars.CLOUDFLARE_ACCOUNT_ID != ''",
      "secrets.FLY_API_TOKEN != ''",
      "secrets.TAILSCALE_OAUTH_CLIENT_SECRET != ''",
    ])
      expect(configured).toContain(input);
    expect(workflow.jobs.deploy.if).toContain("needs.gate.outputs.configured == 'true'");
  });

  test("deploys serialize without cancelling, at exactly the verified commit", () => {
    expect(workflow.concurrency).toEqual({ group: "deploy", "cancel-in-progress": false });
    expect(JSON.stringify(workflow.jobs.gate)).toContain("github.event.workflow_run.head_sha");
    expect(steps.find((step) => step.uses === "actions/checkout@v6")?.with?.ref).toBe(
      "${{ needs.gate.outputs.sha }}",
    );
  });

  test("only the deploy step sees a secret, and it applies the production stack unattended", () => {
    const withSecrets = steps.filter((step) => JSON.stringify(step).includes("secrets."));

    expect(withSecrets).toEqual([deploy]);
    expect(JSON.stringify(workflow.jobs.deploy.env ?? {})).not.toContain("secrets.");
    expect(deploy?.run).toContain("pnpm exec alchemy deploy --stage production --yes --no-input");
    expect(deploy?.env?.SPRITES2_ROOT_TOKEN).toBe("${{ secrets.SPRITES2_ROOT_TOKEN }}");
    expect(deploy?.env?.CLOUDFLARE_API_TOKEN).toBe("${{ secrets.CLOUDFLARE_API_TOKEN }}");
    expect(deploy?.env?.CLOUDFLARE_ACCOUNT_ID).toBe("${{ vars.CLOUDFLARE_ACCOUNT_ID }}");
    expect(deploy?.env?.FLY_API_TOKEN).toBe("${{ secrets.FLY_API_TOKEN }}");
    expect(deploy?.env?.TAILSCALE_OAUTH_CLIENT_SECRET).toBe(
      "${{ secrets.TAILSCALE_OAUTH_CLIENT_SECRET }}",
    );
    // Public-repository logs show step environments; a secret is masked there.
    expect(deploy?.env?.TAILNET_OWNER).toBe("${{ secrets.TAILNET_OWNER }}");
    expect(Object.keys(deploy?.env ?? {}).filter((name) => name.startsWith("ACCESS_"))).toEqual([]);
  });

  test("the relay image is built from the build's output, pushed, and deployed by digest", () => {
    const push = steps.findIndex((step) => step.uses === "docker/build-push-action@v6");

    expect(steps[push]?.with?.context).toBe("relay");
    expect(steps[push]?.with?.push).toBe(true);
    expect(index("pnpm run build")).toBeLessThan(push);
    expect(push).toBeLessThan(index("alchemy deploy"));
    expect(deploy?.env?.RELAY_IMAGE).toContain("@${{ steps.relay-build.outputs.digest }}");
    expect(deploy?.run).toMatch(/@sha256:\[a-f0-9\]\{64\}\$/);
    expect(workflow.jobs.deploy.permissions).toEqual({ contents: "read", packages: "write" });
  });

  test("the build and the fs agent gate run before the deploy, and the gate is never skipped", () => {
    const gate = steps[index("fs-agent:check-published")];

    expect(gate?.env?.FS_AGENT_PUBLISH_WAIT_MINUTES).toMatch(/^\d+$/);
    expect(gate?.if).toBeUndefined();
    expect(index("pnpm run build")).toBeLessThan(index("fs-agent:check-published"));
    expect(index("fs-agent:check-published")).toBeLessThan(index("alchemy deploy"));
    expect(steps.at(-1)).toBe(deploy);
  });

  test("installs mise's pinned flyctl, new enough for `fly sprites`, and no `sprite` CLI", () => {
    const setup = steps.find((step) => step.uses === "jdx/mise-action@v3");
    const pin = /^flyctl = "(\d+)\.(\d+)\.(\d+)"$/m.exec(readFileSync("mise.toml", "utf8"));

    expect(setup?.with?.install_args?.split(/\s+/)).toContain("flyctl");
    expect(pin).not.toBeNull();
    // The `sprite` CLI cannot reach a Sprites 2 organization; `fly sprites` needs 0.5.34.
    expect(pin!.slice(1).map(Number)).toSatisfy(
      ([major, minor, patch]: number[]) =>
        major! > 0 || minor! > 5 || (minor === 5 && patch! >= 34),
    );
    expect(JSON.stringify(steps)).not.toContain("SPRITE_CLI");
  });
});
