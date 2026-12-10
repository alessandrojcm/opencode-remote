import { readFileSync } from "node:fs";
import { BaseImage, isBaseImageRef } from "@remote-opencode/contracts";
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

const PUSHING = "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'";

describe("base image workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/base-image.yml", "utf8"));
  const steps: Step[] = workflow.jobs.build.steps;
  const step = (uses: string) => steps.find((each) => each.uses?.startsWith(uses));

  test("runs for image changes on main and pull requests, and on dispatch", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
    expect(workflow.on.push.branches).toEqual(["main"]);

    for (const trigger of [workflow.on.push, workflow.on.pull_request])
      expect(trigger.paths).toEqual(["images/base/**", ".github/workflows/base-image.yml"]);

    expect(JSON.stringify(workflow)).not.toContain("pull_request_target");
  });

  test("only main pushes log in and push; pull requests build only", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.build.permissions).toEqual({ contents: "read", packages: "write" });
    expect(step("docker/login-action")?.if).toBe(PUSHING);
    expect(step("docker/login-action")?.with?.registry).toBe("ghcr.io");

    const build = step("docker/build-push-action");

    expect(build?.with?.push).toBe(`\${{ ${PUSHING} }}`);
    expect(build?.with?.platforms).toBe("linux/amd64");
    expect(build?.with?.context).toBe("images/base");
  });

  test("tags by commit, never latest, and records the digest-pinned reference", () => {
    const build = step("docker/build-push-action");

    expect(build?.with?.tags).not.toContain("latest");
    expect(steps.find((each) => each.id === "image")?.run).toContain("tag=sha-${GITHUB_SHA::12}");

    const record = steps.find((each) => each.name === "Record the pinned reference");

    expect(record?.if).toBe(PUSHING);
    expect(record?.env?.DIGEST).toBe("${{ steps.build.outputs.digest }}");
    expect(record?.run).toContain('ref="$REPOSITORY:$TAG@$DIGEST"');
    expect(record?.run).toContain("GITHUB_STEP_SUMMARY");
  });
});

describe("base image pin", () => {
  test("is unset or a digest-pinned, explicitly tagged reference to the CI repository", () => {
    expect(BaseImage.repository).toBe("ghcr.io/alessandrojcm/remote-opencode-base");

    if (BaseImage.ref !== null)
      expect(isBaseImageRef(BaseImage.repository, BaseImage.ref)).toBe(true);
  });

  test("accepts only explicit tags with digests in the pinned repository", () => {
    const digest = `sha256:${"a".repeat(64)}`;

    expect(isBaseImageRef(BaseImage.repository, `${BaseImage.repository}:sha-1@${digest}`)).toBe(
      true,
    );

    for (const ref of [
      `${BaseImage.repository}:latest@${digest}`,
      `${BaseImage.repository}:sha-1`,
      `${BaseImage.repository}@${digest}`,
      `ghcr.io/someone/else:sha-1@${digest}`,
    ])
      expect(isBaseImageRef(BaseImage.repository, ref)).toBe(false);
  });
});

describe("base image contents", () => {
  const dockerfile = readFileSync("images/base/Dockerfile", "utf8");
  const check = readFileSync("images/base/check.sh", "utf8");
  const mise = readFileSync("images/base/mise.toml", "utf8");
  const repository = readFileSync("mise.toml", "utf8");

  test("pins its base by digest and keeps no host keys or Rex", () => {
    expect(dockerfile).toMatch(/^FROM ubuntu:26\.04@sha256:[a-f0-9]{64}$/m);
    expect(dockerfile).toContain("rm -f /etc/ssh/ssh_host_*");
    expect(dockerfile).toMatch(/^USER sprite$/m);
    // Comments may explain why; no instruction installs Rex or Tailscale.
    const instructions = dockerfile.replaceAll(/^\s*#.*$/gm, "").toLowerCase();

    expect(instructions).not.toMatch(/\brex\b|tailscale/);
  });

  test("checks every tool it pins, at the repository's versions", () => {
    for (const [, tool, version] of mise.matchAll(/^"?([\w:@/.-]+)"? = "([^"]+)"$/gm)) {
      const label = tool!.replace(/^npm:@sentry\//, "");

      expect(check).toContain(`version ${label} ${version}`);
    }

    // The repository's own pins, plain (`node = "…"`) or tables (`fnox = { version = "…" }`).
    const tools = repository.slice(0, repository.search(/^\[(?!tools\])/m));

    for (const tool of ["node", "pnpm", "fnox", "ast-grep"]) {
      const pinned = new RegExp(`^${tool} = (?:\\{ version = )?"([^"]+)"`, "m").exec(tools)?.[1];

      expect(pinned).toBeDefined();
      expect(mise).toContain(`${tool} = "${pinned}"`);
    }

    expect(dockerfile).toContain(`ARG BUT_VERSION=0.22.3`);
    expect(check).toContain("version but 0.22.3");
    expect(dockerfile).toContain(
      `ARG MISE_VERSION=v${/version mise (\S+)/.exec(check)?.[1] ?? "missing"}`,
    );
  });
});
