import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { parse } from "yaml";

test.each([
  ["check.yml", "static"],
  ["check.yml", "test"],
  ["deploy-brain.yml", "deploy"],
  ["fs-agent-release.yml", "version"],
  ["fs-agent-release.yml", "verify"],
])("%s %s installs the tools required by product verification", (file, job) => {
  const workflow = parse(readFileSync(`.github/workflows/${file}`, "utf8"));

  const steps: Array<{ uses?: string; with?: { install_args?: string } }> =
    workflow.jobs[job].steps;

  const setup = steps.find((step) => step.uses === "jdx/mise-action@v3");
  const installed = setup?.with?.install_args?.split(/\s+/);

  expect(installed).toEqual(expect.arrayContaining(["node", "pnpm", "ast-grep", "fnox"]));
});

test("fnox selects a pinned CLI archive rather than a Packslip skill artifact", () => {
  const config = readFileSync("mise.toml", "utf8");

  expect(config).toContain('fnox = "github:jdx/fnox"');
  expect(config).toMatch(/fnox = \{ version = "1\.40\.0", matching_regex = '\^fnox-/);
});
