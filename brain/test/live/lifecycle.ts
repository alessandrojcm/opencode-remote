import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { ExecCommand, Sprites, SpritesSdk } from "@remote-opencode/sprites";
import { Effect, Layer, Redacted, Schema, Stream } from "effect";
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
import { SandboxProvisioner } from "../../src/lifecycle/provisioner.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { BrainSpawner } from "../../src/routing/spawner.ts";
import { spriteTransports } from "../../src/routing/sprites-transport.ts";
import { SandboxTransports, shq } from "../../src/routing/transport.ts";
import { TestBrainProcess } from "../files.ts";
import { nodeExec } from "../../../tooling/sprites-tokens.ts";

/**
 * Opt-in and resource-creating: the real create pipeline, standing in for the Brain, against new
 * Sprites it then destroys. See brain/README.md.
 *
 * It runs from a Brain-shaped Sprite holding the Brain label, over the internal network, with a
 * Brain-shaped child token (`SPRITE_TOKEN`) scoped to `BRAIN_LIVE_SANDBOX_PREFIX` and the
 * root-labelled template `BRAIN_LIVE_TEMPLATE`. Two Projects are created: the first builds and checkpoints the template, the second forks the
 *   ready one, and each is timed from `create` to a routed Sandbox. `test/live/templates-by-fork.ts`
 *   sets this up with the root token and removes everything afterwards.
 */
const token = process.env.SPRITE_TOKEN;
const sandboxPrefix = process.env.BRAIN_LIVE_SANDBOX_PREFIX ?? "";

if (!token || !/^[a-z0-9][a-z0-9-]*-$/.test(sandboxPrefix))
  throw new Error(
    "SPRITE_TOKEN and BRAIN_LIVE_SANDBOX_PREFIX are required for the lifecycle live suite",
  );

const template = process.env.BRAIN_LIVE_TEMPLATE ?? `${sandboxPrefix}template`;
const sandboxLabel = process.env.BRAIN_LIVE_SANDBOX_LABEL ?? "remote-opencode-sandbox";

/** A pre-publication tarball already on this host, of the pinned version (AGENTS.md). */
const fsAgent = process.env.BRAIN_LIVE_FS_AGENT_PACKAGE
  ? { ...pinnedFsAgent, spec: process.env.BRAIN_LIVE_FS_AGENT_PACKAGE }
  : pinnedFsAgent;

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

/** A second Project, forked from the template the first one built. */
const SECOND_REPOSITORY = "https://github.com/octocat/Spoon-Knife";
const PREFIX = `${sandboxPrefix}hello-world-`;

const root = mkdtempSync(path.join(tmpdir(), "lifecycle-live-"));
const sshDirectory = path.join(root, "ssh");
const blueprints = path.join(root, "blueprints");

/**
 * `Sprites` over the child token without the `sbx-` name policy, which the test prefix
 * falls outside; the token itself is scoped to the prefix, and listing stays inside it.
 */
const unguarded = Layer.effect(
  Sprites,
  Effect.map(SpritesSdk, (sdk) =>
    Sprites.of({
      ...sdk,
      list: () => sdk.list(sandboxPrefix),
      exec: (name, argv, options) =>
        Effect.flatMap(
          Schema.decodeUnknownEffect(ExecCommand)(argv).pipe(Effect.orDie),
          (command) => sdk.exec(name, command, options),
        ),
    }),
  ),
).pipe(Layer.provide(SpritesSdk.layer(Redacted.make(token))));

const sprites = unguarded.pipe(Layer.provide(nodeExec));

const withSprites = <A, E>(effect: Effect.Effect<A, E, Sprites>) =>
  Effect.runPromise(effect.pipe(Effect.provide(sprites)));

/** Sprites with this suite's prefix that existed before it; never destroyed by it. */
let before: ReadonlySet<string> = new Set();

const transports = spriteTransports({ directory: sshDirectory, listed: () => undefined }).pipe(
  Layer.provideMerge(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess, NodeFileSystem.layer)),
);

const agentLayer = SandboxFsAgent.layer(fsAgent).pipe(Layer.provideMerge(transports));

const provisioner = SandboxProvisioner.layer({
  directory: sshDirectory,
  sandboxLabel,
  template,
  fsAgent,
});

const lifecycle = ProjectLifecycle.layer({ projectsRoot: "/projects", sandboxPrefix }).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ProjectStore.layerMemory(),
      Blueprints.layer(blueprints).pipe(Layer.provide(NodeServices.layer)),
      provisioner.pipe(Layer.provide(sprites), Layer.provide(NodeServices.layer)),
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
      }).pipe(Layer.provide(ConfigRepoLock.layer), Layer.provide(NodeServices.layer)),
    ),
  ),
  Layer.provideMerge(agentLayer),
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

/** Sprites 2: create-to-ready of each Project and what makes its Sandbox distinct. */
interface Forked {
  readonly sandbox: string;
  readonly createToReadyMs: number;
  /** Create until `awaitRoute` answered: when the Project could be opened. */
  readonly createToRouteMs: number;
  readonly routeWait: string;
  readonly state: string | undefined;
  readonly labels: readonly string[];
  readonly pinnedKey: string;
  readonly reportedKey: string;
}

let forked: readonly Forked[] = [];

let result: {
  readonly status: Effect.Success<ReturnType<ProjectLifecycle["Service"]["status"]>>;
  readonly checks: Readonly<Record<string, { code: number; stdout: string; stderr: string }>>;
  readonly fnox: Effect.Success<ReturnType<ProjectLifecycle["Service"]["fnoxStatus"]>>;
};

beforeAll(async () => {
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
    ls -d /projects/octocat/*/.git >/dev/null
    """#
}
`,
  );

  before = new Set(
    (await withSprites(Effect.flatMap(Sprites, (s) => s.list())))
      .map((info) => info.name)
      .filter((name) => name.startsWith(sandboxPrefix)),
  );

  result = await Effect.runPromise(
    Effect.gen(function* () {
      const projects = yield* ProjectLifecycle;
      const started = Date.now();

      const { project } = yield* projects.create({
        repository: REPOSITORY,
        blueprint: "live",
        inputs: {},
        script: 'test -f README && printf "%s" "$BP_GREETING" > "$HOME/.local/state/live37/setup"',
        secretsConnector: secrets !== undefined,
      });

      const firstRoute = yield* projects.awaitRoute(project, "20 minutes");
      const firstRouteMs = Date.now() - started;

      yield* projects.awaitBuild(project);

      const status = yield* projects.status(project);
      const sandbox = status.sandbox?.name ?? "";

      const firstMs = Date.now() - started;
      const secondStarted = Date.now();

      const second = yield* projects.create({
        repository: SECOND_REPOSITORY,
        blueprint: "live",
        inputs: {},
        script: "test -f index.html",
      });

      const secondRoute = yield* projects.awaitRoute(second.project, "20 minutes");
      const secondRouteMs = Date.now() - secondStarted;

      yield* projects.awaitBuild(second.project);

      const secondMs = Date.now() - secondStarted;
      const secondStatus = yield* projects.status(second.project);

      const measured = (
        each: typeof status,
        ms: number,
        route: { readonly wait: string; readonly ms: number },
      ) =>
        Effect.gen(function* () {
          const name = each.sandbox?.name ?? "";

          const info = yield* Effect.flatMap(Sprites, (s) => s.get(name)).pipe(
            Effect.provide(sprites),
          );

          const reported = yield* onSandbox(
            name,
            "cat ~/.config/remote-opencode/sshd/ssh_host_ed25519_key.pub | cut -d' ' -f2",
          );

          return {
            sandbox: name,
            createToReadyMs: ms,
            createToRouteMs: route.ms,
            routeWait: route.wait,
            state: each.operation?.state,
            labels: info.labels,
            pinnedKey:
              readFileSync(path.join(sshDirectory, "known_hosts", name), "utf8")
                .trim()
                .split(" ")[2] ?? "",
            reportedKey: reported.stdout,
          } satisfies Forked;
        });

      forked = [
        yield* measured(status, firstMs, { wait: firstRoute, ms: firstRouteMs }),
        yield* measured(secondStatus, secondMs, { wait: secondRoute, ms: secondRouteMs }),
      ];

      // Never a key: the evidence names Sprites, times and whether keys differ.
      console.log(
        `T66_EVIDENCE=${JSON.stringify({
          projects: forked.map(
            ({ sandbox: name, createToReadyMs, createToRouteMs, state, labels }) => ({
              sandbox: name,
              createToRouteMs,
              createToReadyMs,
              state,
              labels,
            }),
          ),
          hostKeysDistinct: new Set(forked.map((each) => each.pinnedKey)).size === forked.length,
          pinsMatchSandboxes: forked.every((each) => each.pinnedKey === each.reportedKey),
          secondWarnings: secondStatus.warnings,
          secondError: secondStatus.operation?.error,
        })}`,
      );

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
    .filter((name) => name.startsWith(sandboxPrefix) && name !== template && !before.has(name));

  for (const name of created) await withSprites(Effect.flatMap(Sprites, (s) => s.destroy(name)));

  rmSync(root, { recursive: true, force: true });
}, 300_000);

describe("Project lifecycle on a real Sprite", () => {
  test("the build succeeds with an available, routed Sandbox and successful scripts", () => {
    const { status } = result;

    expect(status.operation, JSON.stringify(status)).toMatchObject({
      state: "succeeded",
      stage: "setup",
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

  test("the Blueprint ran after checkout and both scripts saw their public inputs", () => {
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

describe("Sandboxes forked from the template", () => {
  test("both Projects forked the labelled template, were routed and became available", () => {
    expect(forked.map((each) => each.state)).toEqual(["succeeded", "succeeded"]);
    expect(forked.map((each) => each.routeWait)).toEqual(["routed", "routed"]);

    for (const each of forked) expect(each.labels).toContain(sandboxLabel);
  });

  test("each fork has a host key of its own, pinned under its name", () => {
    expect(forked.every((each) => each.pinnedKey.length > 0)).toBe(true);
    expect(forked.every((each) => each.pinnedKey === each.reportedKey)).toBe(true);
    expect(new Set(forked.map((each) => each.pinnedKey)).size).toBe(forked.length);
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
