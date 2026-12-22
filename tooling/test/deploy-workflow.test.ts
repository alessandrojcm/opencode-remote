import { existsSync, readdirSync, readFileSync } from "node:fs";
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

  test("runs on pushes to main, monthly or on dispatch, never for pull requests", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["push", "schedule", "workflow_dispatch"]);
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.jobs.deploy.if).toContain("github.ref == 'refs/heads/main'");
    expect(Object.keys(workflow.jobs)).toEqual(["deploy"]);
    expect(JSON.stringify(workflow)).not.toContain("pull_request:");
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  test("a commit no pull request verified runs the full verify before deploying", () => {
    const gate = steps[0];
    const build = steps[index("pnpm run build")];
    const verify = steps[index("pnpm run verify")];

    expect(gate?.id).toBe("gate");
    expect(gate?.run).toContain("/commits/$SHA/pulls");
    expect(gate?.run).toContain(".merge_commit_sha == ");
    // A merged pull request is not enough: its head must have passed check.yml's `verify`.
    expect(gate?.run).toContain("/commits/$pr_head/check-runs?check_name=verify");
    expect(gate?.run).toContain('.app.slug == "github-actions"');
    expect(gate?.run).toContain('.conclusion == "success"');
    expect(build?.if).toBe("steps.gate.outputs.verified == 'true'");
    expect(verify?.if).toContain("steps.gate.outputs.verified != 'true'");
    expect(index("pnpm run verify")).toBeLessThan(index("alchemy deploy"));

    const check = parse(readFileSync(".github/workflows/check.yml", "utf8"));

    // The required check: it passes only when every part of verify did.
    expect(check.jobs.verify.needs).toEqual(["static", "test"]);
    expect(check.jobs.verify.if).toBe("always()");
    expect(Object.keys(check.on).sort()).toEqual(["pull_request", "workflow_dispatch"]);
  });

  test("only check.yml reports a check run named verify, which the gates trust", () => {
    const reporters = readdirSync(".github/workflows").flatMap((file) => {
      const jobs: Record<string, { name?: string }> = parse(
        readFileSync(`.github/workflows/${file}`, "utf8"),
      ).jobs;

      return Object.entries(jobs)
        .filter(([key, job]) => (job.name ?? key) === "verify")
        .map(([key]) => `${file}:${key}`);
    });

    expect(reporters).toEqual(["check.yml:verify"]);
  });

  test("the monthly run renews Sprites tokens before their renewal window closes", () => {
    expect(workflow.on.schedule).toEqual([{ cron: "17 4 1 * *" }]);
    // Runs on the 1st are at most 31 days apart; GitHub can delay them by hours.
    expect(TOKEN_RENEW_DAYS).toBeGreaterThan(31 + 7);
    expect(existsSync(".github/workflows/sprites-token-rotation.yml")).toBe(false);
  });

  test("the deploy job enters sprites-admin", () => {
    expect(workflow.jobs.deploy.environment).toBe("sprites-admin");
  });

  test("deploys serialize without cancelling, at exactly the verified commit", () => {
    expect(workflow.concurrency).toEqual({ group: "deploy", "cancel-in-progress": false });
    expect(steps[0]?.run).toContain('[ "$head" != "$SHA" ]');
    expect(steps[0]?.env?.SHA).toBe("${{ github.sha }}");
    expect(steps.find((step) => step.uses === "actions/checkout@v6")?.with?.ref).toBe(
      "${{ steps.gate.outputs.sha }}",
    );

    // Every step after the gate is skipped when the commit is no longer main's head.
    for (const step of steps.slice(1)) expect(step.if).toMatch(/steps\.gate\.outputs\./);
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

  test("the relay image is named by its inputs, reused when pushed, and deployed by digest", () => {
    const push = steps.findIndex((step) => step.uses === "docker/build-push-action@v6");
    const name = steps[index("imagetools inspect")];

    expect(name?.run).toContain("relay/Dockerfile relay/start.sh relay/dist/main.mjs");
    expect(steps[push]?.with?.context).toBe("relay");
    expect(steps[push]?.with?.push).toBe(true);
    expect(steps[push]?.if).toContain("steps.relay-image.outputs.digest == ''");
    expect(index("pnpm run build")).toBeLessThan(index("imagetools inspect"));
    expect(push).toBeLessThan(index("alchemy deploy"));
    expect(deploy?.env?.RELAY_IMAGE).toContain(
      "@${{ steps.relay-image.outputs.digest || steps.relay-build.outputs.digest }}",
    );
    expect(deploy?.run).toMatch(/@sha256:\[a-f0-9\]\{64\}\$/);
    expect(workflow.jobs.deploy.permissions).toEqual({
      contents: "read",
      packages: "write",
      "pull-requests": "read",
      checks: "read",
    });
  });

  test("the build and the fs agent gate run before the deploy, and the gate is never skipped", () => {
    const gate = steps[index("fs-agent:check-published")];

    expect(gate?.env?.FS_AGENT_PUBLISH_WAIT_MINUTES).toMatch(/^\d+$/);
    expect(gate?.if).toBe("steps.gate.outputs.sha != ''");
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
