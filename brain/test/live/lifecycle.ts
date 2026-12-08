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
import { SpriteHolds } from "../../src/holds/sprite-holds.ts";
import { TaskHolds } from "../../src/holds/task-holds.ts";
import { SandboxBaseSetup } from "../../src/lifecycle/base-setup.ts";
import { Blueprints } from "../../src/lifecycle/blueprints.ts";
import { GitHubRepositories } from "../../src/lifecycle/github.ts";
import { ProjectLifecycle } from "../../src/lifecycle/lifecycle.ts";
import { ProjectStore } from "../../src/lifecycle/project-store.ts";
import { SandboxProvisioner, sandboxSshConfig } from "../../src/lifecycle/provisioner.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { BrainSpawner } from "../../src/routing/spawner.ts";
import { SPRITE_PROXY_PATH } from "../../src/routing/sprites-transport.ts";
import { SandboxTransports, shq } from "../../src/routing/transport.ts";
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

/**
 * Optional Secrets Connector check: the Connector's gateway URL, the Doppler project/config it
 * reads and the SHA-256 of a test-only value there. The value itself never reaches this process.
 */
const secrets = process.env.BRAIN_LIVE_SECRETS_GATEWAY
  ? {
      gateway: process.env.BRAIN_LIVE_SECRETS_GATEWAY,
      project: process.env.BRAIN_LIVE_SECRETS_PROJECT ?? "",
      config: process.env.BRAIN_LIVE_SECRETS_CONFIG ?? "",
      name: process.env.BRAIN_LIVE_SECRETS_NAME ?? "",
      sha256: process.env.BRAIN_LIVE_SECRETS_SHA256 ?? "",
    }
  : undefined;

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

const transports = SandboxTransports.layer(
  () => ({ options: ["-F", sandboxSshConfig(sshDirectory)] }),
  SPRITE_PROXY_PATH,
).pipe(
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
      TaskHolds.layer().pipe(Layer.provide(SpriteHolds.layerNone)),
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
        secretsConnector: secrets !== undefined,
      });

      yield* projects.awaitBuild(project);

      const status = yield* projects.status(project);
      const sandbox = status.sandbox?.name ?? "";

      const line = (body: string) => onSandbox(sandbox, body);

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

      if (secrets === undefined)
        return { status, checks, fnox: yield* projects.fnoxStatus(project) };

      // The Project opts in from its own fnox.toml, under an explicit live profile.
      const directory = status.directory;

      const toml = [
        "[profiles.live.providers.doppler]",
        'type = "lua"',
        'plugin = "~/.local/share/remote-opencode/fnox/sprites-connector.lua"',
        `options = { gateway = ${JSON.stringify(secrets.gateway)}, project = ${JSON.stringify(secrets.project)}, config = ${JSON.stringify(secrets.config)} }`,
        "",
        "[profiles.live.secrets]",
        `${secrets.name} = { provider = "doppler", value = ${JSON.stringify(secrets.name)} }`,
        "",
      ].join("\n");

      const fnox = `"$HOME/.local/bin/fnox" --no-daemon --non-interactive`;
      const hash = "sha256sum | cut -d' ' -f1";

      const secretChecks = {
        written: yield* line(`printf '%s' ${shq(toml)} > ${shq(`${directory}/fnox.toml`)}`),
        // `fnox get` ends its output with a newline; hash the value alone.
        explicit: yield* line(
          `cd ${shq(directory)} && value=$(${fnox} -P live get ${secrets.name}) && printf %s "$value" | ${hash}`,
        ),
        defaultProfile: yield* line(
          `cd ${shq(directory)} && ${fnox} get ${secrets.name} >/dev/null 2>&1; echo $?`,
        ),
        interactiveLive: yield* onSandbox(
          sandbox,
          `printf '%s\\n' ${shq(`cd ${directory}`)} ${shq(`printf %s "$${secrets.name}" | ${hash}`)} exit | FNOX_PROFILE=live bash -l -i 2>/dev/null`,
        ),
        interactiveDefault: yield* onSandbox(
          sandbox,
          `printf '%s\\n' ${shq(`cd ${directory}`)} ${shq(`printf '[%s]' "\${${secrets.name}:-}"`)} exit | bash -l -i 2>/dev/null`,
        ),
        noProviderToken: yield* line('test -z "${DOPPLER_TOKEN:-}" && test ! -e ~/.doppler'),
      };

      return {
        status,
        checks: { ...checks, ...secretChecks },
        fnox: yield* projects.fnoxStatus(project),
      };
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

  test.skipIf(secrets !== undefined)("fnox status reads the Project through the fs agent", () => {
    expect(result.fnox).toEqual({
      configured: false,
      profile: "default",
      profiles: [],
      requirements: [{ name: "DATABASE_URL", declared: false }],
    });
  });
});

describe.runIf(secrets !== undefined)("Secrets Connector on a real Sprite", () => {
  test("only an explicitly selected Project Sandbox carries the admission label", () => {
    expect(result.status.secretsConnector).toBe(true);
  });

  test("the live profile reads the value through the Connector", () => {
    expect(result.checks["written"]).toMatchObject({ code: 0 });
    expect(result.checks["explicit"]).toMatchObject({ code: 0, stdout: secrets?.sha256 });
  });

  test("no Doppler token is on the Sandbox", () => {
    expect(result.checks["noProviderToken"]).toMatchObject({ code: 0 });
  });

  test("the default profile does not load live values", () => {
    expect(result.checks["defaultProfile"]?.stdout).not.toBe("0");
    expect(result.checks["interactiveDefault"]?.stdout).toContain("[]");
  });

  test("an interactive shell with the live profile selected loads the value", () => {
    expect(result.checks["interactiveLive"]?.stdout).toContain(secrets?.sha256 ?? "unset");
  });

  test("fnox status lists the live profile, never values", () => {
    expect(result.fnox.profiles).toEqual(["default", "live"]);
    expect(JSON.stringify(result.fnox)).not.toContain(secrets?.sha256 ?? "unset");
  });
});
