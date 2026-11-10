import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { Sprites } from "@remote-opencode/sprites";
import { Effect, Layer, Redacted, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { ConfigRepoLock, ConfigRepos } from "../../src/config-repos/config-repos.ts";
import { agentFileBackend } from "../../src/files/agent.ts";
import { pinnedFsAgent, SandboxFsAgent } from "../../src/files/sandbox-fs-agent.ts";
import { SpriteTasks } from "../../src/holds/sprite-tasks.ts";
import { TaskHolds } from "../../src/holds/task-holds.ts";
import { SandboxBaseSetup } from "../../src/lifecycle/base-setup.ts";
import { Blueprints } from "../../src/lifecycle/blueprints.ts";
import { GitHubRepositories } from "../../src/lifecycle/github.ts";
import { ProjectLifecycle } from "../../src/lifecycle/lifecycle.ts";
import { ProjectStore } from "../../src/lifecycle/project-store.ts";
import { SandboxProvisioner, sandboxSshConfig } from "../../src/lifecycle/provisioner.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { BrainSpawner } from "../../src/routing/spawner.ts";
import { SANDBOX_PATH, SandboxTransports } from "../../src/routing/transport.ts";
import { TestBrainProcess } from "../files.ts";

/**
 * Opt-in and resource-creating: the real create pipeline from this machine, standing in for
 * the Brain, against one new Sprite it then destroys. See brain/README.md.
 */
const organization = process.env.BRAIN_LIVE_SPRITES_ORG;
const token = process.env.SPRITE_TOKEN;

if (!organization || !token)
  throw new Error(
    "BRAIN_LIVE_SPRITES_ORG and SPRITE_TOKEN are required for the lifecycle live suite",
  );

/** A small public repository: no GitHub credential is involved. */
const REPOSITORY = "https://github.com/octocat/Hello-World";
const PREFIX = "sbx-hello-world-";

const root = mkdtempSync(path.join(tmpdir(), "lifecycle-live-"));
const tokenFile = path.join(root, "sandbox-token");
const sshDirectory = path.join(root, "ssh");
const blueprints = path.join(root, "blueprints");
const sprite = execFileSync("sh", ["-c", "command -v sprite"], { encoding: "utf8" }).trim();

const sprites = Sprites.layer({ prefix: "sbx-", token: Redacted.make(token) });

const withSprites = <A, E>(effect: Effect.Effect<A, E, Sprites>) =>
  Effect.runPromise(effect.pipe(Effect.provide(sprites)));

/** Sprites with this suite's prefix that existed before it; never destroyed by it. */
let before: ReadonlySet<string> = new Set();

const transports = SandboxTransports.layer(() => ({
  options: ["-F", sandboxSshConfig(sshDirectory)],
})).pipe(
  Layer.provideMerge(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess, NodeFileSystem.layer)),
);

const fsAgent = SandboxFsAgent.layer(pinnedFsAgent).pipe(Layer.provideMerge(transports));

const lifecycle = ProjectLifecycle.layer({ projectsRoot: "/projects" }).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ProjectStore.layerMemory(),
      Blueprints.layer(blueprints).pipe(Layer.provide(NodeServices.layer)),
      SandboxProvisioner.layer({ directory: sshDirectory, organization, tokenFile, sprite }).pipe(
        Layer.provide(sprites),
        Layer.provide(NodeServices.layer),
      ),
      SandboxBaseSetup.layer,
      SandboxRouter.layer({ routes: [], dataDirectory: path.join(root, "data") }).pipe(
        Layer.provide(ProjectRouteStore.layerMemory()),
      ),
      TaskHolds.layer().pipe(Layer.provide(SpriteTasks.layerNone)),
      GitHubRepositories.layerUnavailable,
      agentFileBackend,
      ConfigRepos.layerTest({
        skills: path.join(root, "absent-skills"),
        opencode: path.join(root, "absent-opencode"),
        state: path.join(root, "config-state"),
      }).pipe(Layer.provide(ConfigRepoLock.layer), Layer.provide(NodeServices.layer)),
    ),
  ),
  Layer.provideMerge(fsAgent),
);

/** A shell line on the Sandbox: exit code and output, through the production transport. */
const onSandbox = (sandbox: string, line: string) =>
  Effect.flatMap(SandboxTransports, (all) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* all(sandbox).run(line, { stdin: "ignore" });

        const [code, stdout, stderr] = yield* Effect.all(
          [
            child.exitCode,
            Stream.mkString(Stream.decodeText(child.stdout)),
            Stream.mkString(Stream.decodeText(child.stderr)),
          ],
          { concurrency: 3 },
        );

        return { code: Number(code), stdout: stdout.trim(), stderr: stderr.trim() };
      }),
    ),
  );

let result: {
  readonly status: Effect.Success<ReturnType<ProjectLifecycle["Service"]["status"]>>;
  readonly checks: Readonly<Record<string, { code: number; stdout: string; stderr: string }>>;
  readonly fnox: Effect.Success<ReturnType<ProjectLifecycle["Service"]["fnoxStatus"]>>;
};

beforeAll(async () => {
  writeFileSync(tokenFile, token, { mode: 0o600 });
  mkdirSync(blueprints);
  writeFileSync(
    path.join(blueprints, "live.kdl"),
    `blueprint "live" schema=1 {
  name "Live acceptance"
  input "GREETING" default="hello"
  secret "DATABASE_URL"
  install #"""
    mkdir -p "$HOME/.local/state/live37"
    printf '%s' "$BP_GREETING" > "$HOME/.local/state/live37/installed"
    test ! -e /projects/octocat/Hello-World
    """#
}
`,
  );

  before = new Set(
    (await withSprites(Effect.flatMap(Sprites, (s) => s.list())))
      .map((info) => info.name)
      .filter((name) => name.startsWith(PREFIX)),
  );

  result = await Effect.runPromise(
    Effect.gen(function* () {
      const projects = yield* ProjectLifecycle;

      const { project } = yield* projects.create({
        repository: REPOSITORY,
        blueprint: "live",
        inputs: {},
        script: 'test -f README && printf "%s" "$BP_GREETING" > "$HOME/.local/state/live37/setup"',
      });

      yield* projects.awaitBuild(project);

      const status = yield* projects.status(project);
      const sandbox = status.sandbox?.name ?? "";

      const line = (body: string) => onSandbox(sandbox, `${SANDBOX_PATH}; ${body}`);

      const checks = {
        quiet: yield* line("true"),
        fnox: yield* line('"$HOME/.local/bin/fnox" --version'),
        provider: yield* line("test -f ~/.local/share/remote-opencode/fnox/sprites-connector.lua"),
        activated: yield* onSandbox(sandbox, "bash -l -i -c 'declare -F _fnox_hook' 2>/dev/null"),
        noToken: yield* line(
          'test -z "${SPRITE_TOKEN:-}" && ! grep -rqs SPRITE_TOKEN ~/.bash_profile ~/.bashrc',
        ),
        scripts: yield* line(
          "cat ~/.local/state/live37/installed; echo; cat ~/.local/state/live37/setup",
        ),
        checkout: yield* line(
          "git -C /projects/octocat/Hello-World rev-parse --is-inside-work-tree",
        ),
        sshd: yield* line(
          "grep -x 'PerSourcePenalties no' ~/.config/remote-opencode/sshd/sshd_config",
        ),
      };

      return { status, checks, fnox: yield* projects.fnoxStatus(project) };
    }).pipe(Effect.provide(lifecycle)),
  );
}, 1_800_000);

afterAll(async () => {
  // Only Sprites this run created: the suite's prefix, absent before it started.
  const created = (await withSprites(Effect.flatMap(Sprites, (s) => s.list())))
    .map((info) => info.name)
    .filter((name) => name.startsWith(PREFIX) && !before.has(name));

  for (const name of created) await withSprites(Effect.flatMap(Sprites, (s) => s.destroy(name)));

  rmSync(root, { recursive: true, force: true });
}, 300_000);

describe("Project lifecycle on a real Sprite", () => {
  test("the build succeeds with an available, routed Sandbox and successful scripts", () => {
    const { status } = result;

    expect(status.operation, JSON.stringify(status)).toMatchObject({
      state: "succeeded",
      stage: "route",
    });
    expect(status.sandbox).toMatchObject({ available: true, generation: 1 });
    expect(status.sandbox?.name.startsWith(PREFIX)).toBe(true);
    expect(status.scripts.install).toMatchObject({ outcome: "succeeded" });
    expect(status.scripts.setup).toMatchObject({ outcome: "succeeded" });
    expect(status.warnings).toEqual([]);
    expect(status.resources).toEqual([
      { kind: "sprite", name: status.sandbox?.name, state: "created" },
    ]);
  });

  test("the Blueprint ran before checkout and both scripts saw their public inputs", () => {
    expect(result.checks.scripts).toMatchObject({ code: 0, stdout: "hello\nhello" });
    expect(result.checks.checkout).toMatchObject({ code: 0, stdout: "true" });
  });

  test("base setup installed pinned fnox, the Connector provider and login-shell activation", () => {
    expect(result.checks.fnox).toMatchObject({ code: 0, stdout: "fnox 1.40.0" });
    expect(result.checks.provider).toMatchObject({ code: 0 });
    expect(result.checks.activated).toMatchObject({ code: 0, stdout: "_fnox_hook" });
  });

  test("routed commands are quiet and the Sandbox holds no Sprites token", () => {
    expect(result.checks.quiet).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(result.checks.noToken).toMatchObject({ code: 0 });
    expect(result.checks.sshd).toMatchObject({ code: 0 });
  });

  test("fnox status reads the Project through the fs agent", () => {
    expect(result.fnox).toEqual({
      configured: false,
      profile: "default",
      profiles: [],
      requirements: [{ name: "DATABASE_URL", declared: false }],
    });
  });
});
