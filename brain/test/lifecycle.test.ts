import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { type Duration, Effect, Layer, Ref, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { ConfigRepoLock, ConfigRepos } from "../src/config-repos/config-repos.ts";
import { SpriteHolds } from "../src/holds/sprite-holds.ts";
import { TaskHolds } from "../src/holds/task-holds.ts";
import { SandboxBaseSetup } from "../src/lifecycle/base-setup.ts";
import { Blueprints } from "../src/lifecycle/blueprints.ts";
import { GitHubRepositories } from "../src/lifecycle/github.ts";
import {
  DEFAULT_PROJECT_SETUP,
  ProjectLifecycle,
  githubRepository,
  projectRoutes,
  type CreateProject,
} from "../src/lifecycle/lifecycle.ts";
import { ProjectRecord, ProjectStore, ProjectStoreError } from "../src/lifecycle/project-store.ts";
import { ProvisionError, SandboxProvisioner } from "../src/lifecycle/provisioner.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import type { BrainSpawner } from "../src/routing/spawner.ts";
import { type BrainProcess, SandboxTransports, shq } from "../src/routing/transport.ts";
import { LocalBackend, LocalTransports } from "./files.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "lifecycle-")));
const previousGitConfig = process.env.GIT_CONFIG_GLOBAL;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });

/** A bare upstream that `https://github.com/o/<name>` resolves to through `insteadOf`. */
function upstream(name: string, files: Readonly<Record<string, string>> = {}) {
  const bare = path.join(root, "upstreams", `${name}.git`);
  const author = path.join(root, "authors", name);

  mkdirSync(path.dirname(bare), { recursive: true });
  git(root, "init", "-q", "--bare", "--initial-branch=main", bare);
  git(root, "clone", "-q", bare, author);
  git(author, "config", "user.email", "test@example.invalid");
  git(author, "config", "user.name", "Test");

  for (const [file, content] of Object.entries({ "README.md": name, ...files }))
    writeFileSync(path.join(author, file), content);

  git(author, "add", ".");
  git(author, "commit", "-q", "-m", "init");
  git(author, "push", "-q", "-u", "origin", "main");

  return bare;
}

const rewrites: string[] = [];

function rewrite(name: string, target: string) {
  rewrites.push(`[url "file://${target}"]\n  insteadOf = https://github.com/o/${name}\n`);
  writeFileSync(path.join(root, "gitconfig"), rewrites.join(""));
}

beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = path.join(root, "gitconfig");

  for (const name of [
    "app",
    "fails",
    "slow",
    "edit",
    "fnox",
    "restart",
    "cancel",
    "warn",
    "timeout",
    "base",
  ])
    rewrite(name, upstream(name, name === "fnox" ? { "fnox.toml": FNOX_TOML } : {}));

  rewrite("missing", path.join(root, "upstreams", "missing.git"));

  const skills = path.join(root, "home", ".agents");

  mkdirSync(skills, { recursive: true });
  git(skills, "init", "-q");
  git(skills, "remote", "add", "origin", "https://github.com/o/skills.git");
}, 60000);

afterAll(() => {
  if (previousGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = previousGitConfig;

  rmSync(root, { recursive: true, force: true });
});

const FNOX_TOML = `[providers.plain]
type = "plain"

[secrets]
DATABASE_URL = { provider = "plain", value = "postgres://plaintext-dev-value" }

[profiles.live.secrets]
STRIPE_KEY = { provider = "plain", value = "sk-plaintext" }
`;

let worlds = 0;

interface World {
  readonly directory: string;
  readonly blueprints: string;
  readonly projects: string;
  readonly store: string;
  readonly marker: (name: string) => string;
  readonly blueprint: (id: string, install: string, extra?: string) => void;
}

/** A fresh Brain: its own Blueprint directory, Project store and Projects root. */
function world(): World {
  const directory = path.join(root, `world-${++worlds}`);
  const blueprints = path.join(directory, "blueprints");

  mkdirSync(blueprints, { recursive: true });
  mkdirSync(path.join(directory, "markers"));

  return {
    directory,
    blueprints,
    projects: path.join(directory, "projects"),
    store: path.join(directory, "state", "projects.json"),
    marker: (name) => path.join(directory, "markers", name),
    blueprint: (id, install, extra = "") =>
      writeFileSync(
        path.join(blueprints, `${id}.kdl`),
        `blueprint "${id}" schema=1 {\n  name "${id}"\n  ${extra}\n  install #"""\n${install}\n"""#\n}\n`,
      ),
  };
}

interface Seams {
  readonly provisioner?: Layer.Layer<SandboxProvisioner>;
  readonly baseSetup?: Layer.Layer<SandboxBaseSetup>;
  readonly scriptTimeout?: Duration.Input;
  readonly store?: Layer.Layer<ProjectStore>;
  readonly github?: Layer.Layer<GitHubRepositories>;
  readonly transports?: Layer.Layer<SandboxTransports | BrainSpawner | BrainProcess>;
}

/** `LocalTransports` with `directory` first on every line's PATH, ahead of the tool directories. */
function pathFirst(
  directory: string,
): Layer.Layer<SandboxTransports | BrainSpawner | BrainProcess> {
  return Layer.effect(
    SandboxTransports,
    Effect.gen(function* () {
      const transports = yield* SandboxTransports;

      return SandboxTransports.of((sandbox) => {
        const transport = transports(sandbox);

        return {
          ...transport,
          run: (line, options) =>
            transport.run(`export PATH=${shq(directory)}:"$PATH"; ${line}`, options),
        };
      });
    }),
  ).pipe(Layer.provideMerge(LocalTransports));
}

const tasks = Layer.fresh(SpriteHolds.layerMemory);

function layer(at: World, seams: Seams = {}) {
  const configPaths = {
    skills: path.join(root, "home", ".agents"),
    opencode: path.join(at.directory, "opencode"),
  };

  const router = SandboxRouter.layer({
    routes: [],
    dataDirectory: path.join(at.directory, "data"),
  }).pipe(Layer.provide(ProjectRouteStore.layerMemory()));

  return ProjectLifecycle.layer({
    projectsRoot: at.projects,
    scriptTimeout: seams.scriptTimeout,
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        seams.store ?? ProjectStore.layer(at.store).pipe(Layer.provide(NodeFileSystem.layer)),
        Blueprints.layer(at.blueprints).pipe(Layer.provide(NodeServices.layer)),
        seams.provisioner ?? SandboxProvisioner.layerLocal,
        seams.baseSetup ?? SandboxBaseSetup.layerTest(),
        router,
        TaskHolds.layer().pipe(Layer.provideMerge(tasks)),
        seams.github ?? GitHubRepositories.layerTest([]),
        LocalBackend,
        ConfigRepos.layerTest(configPaths).pipe(
          Layer.provide(ConfigRepoLock.layer),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
    Layer.provideMerge(seams.transports ?? LocalTransports),
  );
}

type Services = Layer.Success<ReturnType<typeof layer>>;

const run = <A, E>(at: World, effect: Effect.Effect<A, E, Services>, seams?: Seams) =>
  Effect.runPromise(effect.pipe(Effect.provide(layer(at, seams))));

const create = (input: Partial<CreateProject> & { readonly repository: string }) =>
  Effect.flatMap(ProjectLifecycle, (lifecycle) =>
    lifecycle.create({ blueprint: "node", inputs: {}, script: "", ...input }),
  );

/** Creates a Project and waits for its build to settle; returns its status. */
const built = (input: Partial<CreateProject> & { readonly repository: string }) =>
  Effect.gen(function* () {
    const lifecycle = yield* ProjectLifecycle;
    const { project } = yield* create(input);

    yield* lifecycle.awaitBuild(project);

    return yield* lifecycle.status(project);
  });

const refusal = (input: Partial<CreateProject> & { readonly repository: string }) =>
  create(input).pipe(Effect.flip);

describe("ProjectLifecycle repositories", () => {
  test("lists only public repositories that are not Config repos, through the gateway", async () => {
    const repos = [
      { full_name: "o/app", private: false, default_branch: "main" },
      { full_name: "o/secret", private: true, default_branch: "main" },
      // The skills Config repo's origin is `https://github.com/o/skills.git`.
      { full_name: "O/Skills", private: false, default_branch: "main" },
      { full_name: "other/lib", private: false, default_branch: "trunk" },
    ];

    const fetch: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify(repos), { headers: { "content-type": "application/json" } });

    const github = GitHubRepositories.layer("http://sprite.internal/v1/gateway/github/c").pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
    );

    const listed = await run(
      world(),
      Effect.flatMap(ProjectLifecycle, (lifecycle) => lifecycle.repositories),
      { github },
    );

    expect(listed.map((each) => each.url)).toEqual([
      "https://github.com/o/app",
      "https://github.com/other/lib",
    ]);
  });
});

describe("ProjectLifecycle create", () => {
  test("builds an available, routed Sandbox: base setup, checkout, route, Blueprint, Project setup", async () => {
    const at = world();
    const applied = await Effect.runPromise(Ref.make<readonly string[]>([]));

    at.blueprint(
      "node",
      `printf '%s' "$BP_NODE_VERSION:$BP_MODE" > ${at.marker("install")}\ntest -e ${at.projects}/o/app/README.md`,
      'input "NODE_VERSION" default="26"\n  input "MODE" required=#true',
    );

    const result = await run(
      at,
      Effect.gen(function* () {
        const status = yield* built({
          repository: "https://github.com/o/app",
          inputs: { MODE: "web" },
          script: `pwd > ${at.marker("setup")}\nprintf %s "$BP_MODE" >> ${at.marker("setup")}`,
        });

        const router = yield* SandboxRouter;
        const holds = yield* TaskHolds;

        return {
          status,
          routed: yield* router.sandboxFor(path.join(at.projects, "o", "app", "README.md")),
          holds: yield* holds.holds,
        };
      }),
      { baseSetup: SandboxBaseSetup.layerTest({ applied }) },
    );

    const { status } = result;
    const directory = path.join(at.projects, "o", "app");

    expect(status.operation).toMatchObject({ kind: "create", state: "succeeded", stage: "setup" });
    expect(status.sandbox).toMatchObject({ generation: 1, available: true });
    expect(status.sandbox?.name).toMatch(/^sbx-app-[a-f0-9]{6}$/);
    expect(result.routed).toBe(status.sandbox?.name);
    expect(await Effect.runPromise(Ref.get(applied))).toEqual([status.sandbox?.name]);
    expect(status.directory).toBe(directory);
    expect(readFileSync(path.join(directory, "README.md"), "utf8")).toBe("app");
    // The Blueprint ran after checkout, with public inputs only as BP_* variables.
    expect(readFileSync(at.marker("install"), "utf8")).toBe("26:web");
    expect(readFileSync(at.marker("setup"), "utf8")).toBe(`${directory}\nweb`);
    expect(status.scripts.install).toMatchObject({
      outcome: "succeeded",
      attempted: status.captured?.blueprintVersion,
      successful: status.captured?.blueprintVersion,
    });
    expect(status.scripts.setup).toMatchObject({
      outcome: "succeeded",
      attempted: status.captured?.setupVersion,
      successful: status.captured?.setupVersion,
    });
    expect(status.warnings).toEqual([]);
    expect(status.outOfDate).toBe(false);
    expect(status.resources).toEqual([
      { kind: "sprite", name: status.sandbox?.name, state: "created" },
    ]);
    // The lifecycle hold lasts exactly as long as the build.
    expect(result.holds).toEqual([]);
  });

  test("routes the Project before its scripts run, and holds it until they finish", async () => {
    const at = world();
    const directory = path.join(at.projects, "o", "slow");

    at.blueprint(
      "node",
      `touch ${at.marker("installing")}\nwhile [ ! -e ${at.marker("release")} ]; do sleep 0.05; done`,
    );

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const router = yield* SandboxRouter;
        const holds = yield* TaskHolds;

        const { project } = yield* create({
          repository: "https://github.com/o/slow",
          script: `touch ${at.marker("setup")}`,
        });

        // Two callers wait on the one create; neither waits for the blocked Blueprint.
        const waits = yield* Effect.all(
          [
            lifecycle.awaitRoute(project, "30 seconds"),
            lifecycle.awaitRoute(project, "30 seconds"),
          ],
          { concurrency: 2 },
        );

        yield* Effect.sleep("50 millis").pipe(
          Effect.repeat({ until: () => existsSync(at.marker("installing")) }),
        );

        const during = {
          status: yield* lifecycle.status(project),
          routed: yield* router.sandboxFor(directory),
          holds: yield* holds.holds,
          setupStarted: existsSync(at.marker("setup")),
        };

        writeFileSync(at.marker("release"), "");
        yield* lifecycle.awaitBuild(project);

        return {
          waits,
          during,
          after: yield* lifecycle.status(project),
          holdsAfter: yield* holds.holds,
          again: yield* lifecycle.awaitRoute(project, "1 second"),
        };
      }),
    );

    expect(result.waits).toEqual(["routed", "routed"]);
    expect(result.during.status.sandbox?.available).toBe(true);
    expect(result.during.routed).toBe(result.during.status.sandbox?.name);
    expect(result.during.status.operation).toMatchObject({ state: "running", stage: "blueprint" });
    expect(result.during.status.scripts).toEqual({ install: null, setup: null });
    expect(result.during.setupStarted).toBe(false);
    // The build's hold covers the scripts that run after the route.
    expect(result.during.holds).toHaveLength(1);
    expect(result.after.operation).toMatchObject({ state: "succeeded", stage: "setup" });
    expect(result.after.scripts.setup).toMatchObject({ outcome: "succeeded" });
    expect(existsSync(at.marker("setup"))).toBe(true);
    expect(result.holdsAfter).toEqual([]);
    expect(result.again).toBe("routed");
  });

  test("the default setup tries mise and accepts its failure: routed, available, no warning", async () => {
    const at = world();
    const bin = path.join(at.directory, "bin");

    at.blueprint("base", "true");
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "mise"),
      `#!/bin/sh\necho "$*" >> ${at.marker("mise")}\nexit 1\n`,
      { mode: 0o755 },
    );

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;

        const { project } = yield* lifecycle.create({
          repository: "https://github.com/o/app",
          ...DEFAULT_PROJECT_SETUP,
        });

        const routed = yield* lifecycle.awaitRoute(project, "30 seconds");

        yield* lifecycle.awaitBuild(project);

        const router = yield* SandboxRouter;

        return {
          routed,
          status: yield* lifecycle.status(project),
          sandbox: yield* router.sandboxFor(path.join(at.projects, "o", "app")),
        };
      }),
      { transports: pathFirst(bin) },
    );

    expect(result.routed).toBe("routed");
    expect(result.status.desired).toMatchObject({ blueprint: "base", inputs: {} });
    expect(readFileSync(at.marker("mise"), "utf8")).toBe("trust --yes\ninstall\n");
    expect(result.status.operation).toMatchObject({ state: "succeeded", stage: "setup" });
    expect(result.status.sandbox?.available).toBe(true);
    expect(result.sandbox).toBe(result.status.sandbox?.name);
    expect(result.status.scripts.setup).toMatchObject({ outcome: "succeeded" });
    expect(result.status.warnings).toEqual([]);
  });

  test("records the Project durably with its captured setup", async () => {
    const at = world();

    at.blueprint("node", "true");
    await run(at, built({ repository: "https://github.com/o/app.git", inputs: {} }));

    const stored = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ projects: Schema.Array(ProjectRecord) })),
    )(readFileSync(at.store, "utf8"));

    expect(stored.projects).toHaveLength(1);
    expect(stored.projects[0]).toMatchObject({
      repository: "https://github.com/o/app",
      setup: { revision: 1, blueprint: "node", inputs: {}, script: "" },
      captured: { blueprint: "node", install: "true" },
    });
    expect(projectRoutes(stored.projects)).toEqual([
      { prefix: path.join(at.projects, "o", "app"), sandbox: stored.projects[0]?.sandbox?.name },
    ]);
  });

  test.each([
    [
      "a URL that is not GitHub HTTPS",
      { repository: "git@github.com:o/app.git" },
      "credential-free GitHub HTTPS",
    ],
    [
      "a URL with credentials",
      { repository: "https://token@github.com/o/app" },
      "credential-free GitHub HTTPS",
    ],
    [
      "a missing Blueprint",
      { repository: "https://github.com/o/app", blueprint: "python" },
      "Blueprint python is not usable",
    ],
    [
      "an unknown input",
      { repository: "https://github.com/o/app", inputs: { OTHER: "x" } },
      "setup is invalid",
    ],
    [
      "invalid setup syntax",
      { repository: "https://github.com/o/app", script: "if then" },
      "setup is invalid",
    ],
    ["a Config repo", { repository: "https://github.com/o/skills" }, "never get a Sandbox"],
  ])("refuses %s before any Sprite exists", async (_, input, reason) => {
    const at = world();
    const created: string[] = [];

    at.blueprint("node", "true");

    const recording = Layer.succeed(
      SandboxProvisioner,
      SandboxProvisioner.of({
        create: (name) => Effect.sync(() => void created.push(name)),
        connect: () => Effect.void,
        destroy: () => Effect.void,
        prepareTemplate: Effect.die("unused"),
      }),
    );

    const error = await run(at, refusal(input), { provisioner: recording });

    expect(error.reason).toContain(reason);
    expect(created).toEqual([]);
    expect(existsSync(at.store)).toBe(false);
  });

  test("validation issues locate the field without echoing the script", async () => {
    const at = world();

    at.blueprint("node", "true", 'input "MODE" required=#true');

    const error = await run(
      at,
      refusal({
        repository: "https://github.com/o/app",
        inputs: { OTHER: "x" },
        script: "echo hunter2\nfi",
      }),
    );

    expect(error.issues).toEqual([
      { field: "input OTHER", message: "Unknown input" },
      { field: "input MODE", message: "Required input has no value" },
      { field: "script", message: "Invalid shell syntax at line 2" },
    ]);
    expect(JSON.stringify(error)).not.toContain("hunter2");
  });

  test("refuses a repository that is already a Project", async () => {
    const at = world();

    at.blueprint("node", "true");

    const error = await run(
      at,
      Effect.gen(function* () {
        yield* built({ repository: "https://github.com/o/app" });

        return yield* refusal({ repository: "https://github.com/O/App.git" });
      }),
    );

    expect(error.reason).toBe("https://github.com/O/App is already a Project");
  });
});

describe("ProjectLifecycle setup warnings", () => {
  test("a failed Blueprint installation leaves an available Sandbox with a warning", async () => {
    const at = world();

    at.blueprint("node", "exit 7");

    const status = await run(
      at,
      built({ repository: "https://github.com/o/warn", script: `touch ${at.marker("setup")}` }),
    );

    expect(status.operation?.state).toBe("succeeded");
    expect(status.sandbox?.available).toBe(true);
    expect(status.scripts.install).toMatchObject({ outcome: "failed", exitCode: 7 });
    expect(status.scripts.install?.successful).toBeUndefined();
    // Checkout and Project setup continue so the agent can repair the Sandbox.
    expect(existsSync(path.join(at.projects, "o", "warn", "README.md"))).toBe(true);
    expect(existsSync(at.marker("setup"))).toBe(true);
    expect(status.warnings).toEqual([
      "Blueprint installation failed (exit 7); the Sandbox is available for repair",
    ]);
  });

  test("a failed Project setup is a warning, not a successful build", async () => {
    const at = world();

    at.blueprint("node", "true");

    const { status, routed } = await run(
      at,
      Effect.gen(function* () {
        const status = yield* built({ repository: "https://github.com/o/fails", script: "exit 2" });
        const router = yield* SandboxRouter;

        return { status, routed: yield* router.sandboxFor(status.directory) };
      }),
    );

    expect(status.operation).toMatchObject({ state: "succeeded", stage: "setup" });
    expect(status.sandbox?.available).toBe(true);
    expect(routed).toBe(status.sandbox?.name);
    expect(status.scripts.setup).toMatchObject({ outcome: "failed", exitCode: 2 });
    expect(status.scripts.setup?.successful).toBeUndefined();
    expect(status.warnings).toEqual([
      "Project setup failed (exit 2); the Sandbox is available for repair",
    ]);
  });

  test("a script over its time limit is recorded as timed out", async () => {
    const at = world();

    at.blueprint("node", "sleep 30");

    const status = await run(at, built({ repository: "https://github.com/o/timeout" }), {
      scriptTimeout: "300 millis",
    });

    expect(status.scripts.install).toMatchObject({ outcome: "timed-out" });
    expect(status.sandbox?.available).toBe(true);
  });
});

describe("ProjectLifecycle fatal stages", () => {
  test("an unanswered Sprite create is reported and its possible Sprite kept on record", async () => {
    const at = world();

    at.blueprint("node", "true");

    const failing = Layer.succeed(
      SandboxProvisioner,
      SandboxProvisioner.of({
        create: (name) =>
          Effect.fail(
            new ProvisionError({ sandbox: name, reason: "The Sprite could not be created" }),
          ),
        connect: () => Effect.void,
        destroy: () => Effect.void,
        prepareTemplate: Effect.die("unused"),
      }),
    );

    const status = await run(at, built({ repository: "https://github.com/o/app" }), {
      provisioner: failing,
    });

    expect(status.operation).toMatchObject({
      state: "failed",
      stage: "sandbox",
      error: "Failed during creating the Sandbox: The Sprite could not be created",
    });
    expect(status.sandbox).toBeNull();
    expect(status.resources).toEqual([
      { kind: "sprite", name: expect.stringMatching(/^sbx-app-/), state: "requested" },
    ]);
    expect(status.warnings[0]).toMatch(/^Sprite sbx-app-[a-f0-9]+ may exist/);
  });

  test("a base setup failure is fatal and never runs the Blueprint", async () => {
    const at = world();

    at.blueprint("node", `touch ${at.marker("install")}`);

    const status = await run(at, built({ repository: "https://github.com/o/base" }), {
      baseSetup: SandboxBaseSetup.layerTest({ fail: () => "fs agent install failed: offline" }),
    });

    expect(status.operation).toMatchObject({
      state: "failed",
      stage: "base",
      error: "Failed during base setup: fs agent install failed: offline",
    });
    expect(status.sandbox?.available).toBe(false);
    expect(existsSync(at.marker("install"))).toBe(false);
  });

  test("a failed clone is fatal: no Working copy, no route, the Sandbox accounted for", async () => {
    const at = world();

    at.blueprint("node", "true");

    const result = await run(
      at,
      Effect.gen(function* () {
        const status = yield* built({ repository: "https://github.com/o/missing" });
        const router = yield* SandboxRouter;

        return { status, routed: yield* router.sandboxFor(path.join(at.projects, "o", "missing")) };
      }),
    );

    expect(result.status.operation).toMatchObject({ state: "failed", stage: "checkout" });
    expect(result.status.operation?.error).toMatch(
      /^Failed during checkout: The repository could not be cloned \(exit 128\)/,
    );
    expect(result.status.sandbox).toMatchObject({ available: false });
    expect(result.status.resources).toMatchObject([{ state: "created" }]);
    expect(result.routed).toBeUndefined();
  });
});

describe("ProjectLifecycle awaitRoute", () => {
  test("fails with the create's error when the create ends without a route", async () => {
    const at = world();

    at.blueprint("node", "true");

    const error = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const { project } = yield* create({ repository: "https://github.com/o/missing" });

        return yield* lifecycle.awaitRoute(project, "30 seconds").pipe(Effect.flip);
      }),
    );

    expect(error.reason).toMatch(
      /^Failed during checkout: The repository could not be cloned \(exit 128\)/,
    );
  });

  test("answers building at its limit, then the cancellation once the create is cancelled", async () => {
    const at = world();

    at.blueprint("node", "true");

    const stuck = Layer.succeed(
      SandboxProvisioner,
      SandboxProvisioner.of({
        create: () => Effect.never,
        connect: () => Effect.void,
        destroy: () => Effect.void,
        prepareTemplate: Effect.die("unused"),
      }),
    );

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const { project } = yield* create({ repository: "https://github.com/o/app" });
        const limit = yield* lifecycle.awaitRoute(project, "200 millis");

        yield* lifecycle.cancel(project);

        return {
          limit,
          cancelled: yield* lifecycle.awaitRoute(project, "30 seconds").pipe(Effect.flip),
        };
      }),
      { provisioner: stuck },
    );

    expect(result.limit).toBe("building");
    expect(result.cancelled.reason).toBe("Cancelled during the sandbox stage");
  });

  test("refuses an unknown Project", async () => {
    const at = world();

    const error = await run(
      at,
      Effect.flatMap(ProjectLifecycle, (lifecycle) =>
        lifecycle.awaitRoute("p-unknown", "1 second").pipe(Effect.flip),
      ),
    );

    expect(error.reason).toBe("No Project p-unknown");
  });
});

describe("ProjectLifecycle durability", () => {
  test("a failed record write stops the build before it creates an unrecorded Sprite", async () => {
    const at = world();
    const created: string[] = [];

    at.blueprint("node", "true");

    const recording = Layer.succeed(
      SandboxProvisioner,
      SandboxProvisioner.of({
        create: (name) => Effect.sync(() => void created.push(name)),
        connect: () => Effect.void,
        destroy: () => Effect.void,
        prepareTemplate: Effect.die("unused"),
      }),
    );

    // Admission's save succeeds; every later one fails.
    const failingStore = Layer.effect(
      ProjectStore,
      Effect.gen(function* () {
        const saves = yield* Ref.make(0);

        return ProjectStore.of({
          load: Effect.succeed([]),
          save: () =>
            Ref.updateAndGet(saves, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 1
                  ? Effect.void
                  : Effect.fail(
                      new ProjectStoreError({ file: "projects.json", cause: "disk full" }),
                    ),
              ),
            ),
        });
      }),
    );

    const status = await run(at, built({ repository: "https://github.com/o/app" }), {
      provisioner: recording,
      store: failingStore,
    });

    expect(created).toEqual([]);
    expect(status.operation).toMatchObject({
      state: "failed",
      error: "The Project record could not be saved; the build stopped",
    });
  });

  test("a restart keeps records and reports an unfinished build as interrupted, without replay", async () => {
    const at = world();

    at.blueprint("node", `touch ${at.marker("started")}\nsleep 30`);

    // The first Brain stops mid-installation.
    const project = await run(
      at,
      Effect.gen(function* () {
        const { project } = yield* create({ repository: "https://github.com/o/restart" });

        yield* Effect.sleep("100 millis").pipe(
          Effect.repeat({ until: () => existsSync(at.marker("started")) }),
        );

        return project;
      }),
    );

    rmSync(at.marker("started"));

    const status = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;

        yield* Effect.sleep("300 millis");

        return yield* lifecycle.status(project);
      }),
    );

    expect(status.operation).toMatchObject({
      state: "interrupted",
      stage: "blueprint",
      error: "The Brain stopped during the blueprint stage; nothing was replayed",
    });
    // Routed before its scripts: the restarted Brain loads the route and the Project stays usable.
    expect(status.sandbox?.available).toBe(true);
    expect(status.resources).toHaveLength(1);
    expect(existsSync(at.marker("started"))).toBe(false);
  });

  test("a record left running by a crash is interrupted at the next start", async () => {
    const at = world();

    at.blueprint("node", "true");
    mkdirSync(path.dirname(at.store), { recursive: true });

    const record: ProjectRecord = {
      id: "p-crashed",
      repository: "https://github.com/o/app",
      directory: path.join(at.projects, "o", "app"),
      createdAt: 1,
      setup: { revision: 1, blueprint: "node", inputs: {}, script: "" },
      secretsConnector: false,
      sandbox: { name: "sbx-app-000000", generation: 1, available: false },
      captured: null,
      scripts: { install: null, setup: null },
      operation: { id: "op", kind: "create", state: "running", stage: "base", startedAt: 1 },
      resources: [{ kind: "sprite", name: "sbx-app-000000", state: "created" }],
    };

    writeFileSync(at.store, JSON.stringify({ version: 1, projects: [record] }));

    const status = await run(
      at,
      Effect.flatMap(ProjectLifecycle, (lifecycle) => lifecycle.status("p-crashed")),
    );

    expect(status.operation).toMatchObject({ state: "interrupted", stage: "base" });
    expect(JSON.parse(readFileSync(at.store, "utf8")).projects[0].operation.state).toBe(
      "interrupted",
    );
  });

  test("cancel interrupts a build and keeps its resources recorded", async () => {
    const at = world();

    at.blueprint("node", `touch ${at.marker("started")}\nsleep 30`);

    const status = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const { project } = yield* create({ repository: "https://github.com/o/cancel" });

        yield* Effect.sleep("100 millis").pipe(
          Effect.repeat({ until: () => existsSync(at.marker("started")) }),
        );
        yield* lifecycle.cancel(project);

        const cancelledAgain = yield* lifecycle.cancel(project).pipe(Effect.flip);
        const holds = yield* TaskHolds;

        return {
          status: yield* lifecycle.status(project),
          again: cancelledAgain.reason,
          route: yield* lifecycle.awaitRoute(project, "1 second"),
          holds: yield* holds.holds,
        };
      }),
    );

    expect(status.status.operation).toMatchObject({
      state: "cancelled",
      stage: "blueprint",
      error: "Cancelled during the blueprint stage",
    });
    // Cancelling the scripts after the route leaves the Project routed, without the build's hold.
    expect(status.status.sandbox?.available).toBe(true);
    expect(status.route).toBe("routed");
    expect(status.holds).toEqual([]);
    expect(status.status.resources).toMatchObject([{ state: "created" }]);
    expect(status.again).toBe("No build is running for this Project");
  });
});

describe("ProjectLifecycle setup edits and versions", () => {
  test("editing saves a new revision, marks the Sandbox out of date and runs nothing", async () => {
    const at = world();

    at.blueprint("node", `touch ${at.marker("install")}`, 'input "MODE" default="dev"');

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const before = yield* built({ repository: "https://github.com/o/edit" });

        rmSync(at.marker("install"));

        const saved = yield* lifecycle.editSetup(before.project, {
          blueprint: "node",
          inputs: { MODE: "prod" },
          script: `touch ${at.marker("setup")}`,
        });

        const same = yield* lifecycle.editSetup(before.project, {
          blueprint: "node",
          inputs: { MODE: "prod" },
          script: `touch ${at.marker("setup")}`,
        });

        return { saved, same, after: yield* lifecycle.status(before.project) };
      }),
    );

    expect(result.saved).toEqual({ revision: 2, outOfDate: true });
    expect(result.same).toEqual({ revision: 2, outOfDate: true });
    expect(result.after.captured?.revision).toBe(1);
    expect(result.after.desired).toMatchObject({ revision: 2, inputs: { MODE: "prod" } });
    expect(result.after.warnings).toContain(
      "The Blueprint or Project setup changed; Reset to rebuild",
    );
    expect(existsSync(at.marker("install"))).toBe(false);
    expect(existsSync(at.marker("setup"))).toBe(false);
  });

  test("an invalid edit is refused and the saved setup kept", async () => {
    const at = world();

    at.blueprint("node", "true");

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const before = yield* built({ repository: "https://github.com/o/edit" });

        const error = yield* lifecycle
          .editSetup(before.project, { blueprint: "node", inputs: { NOPE: "1" }, script: "" })
          .pipe(Effect.flip);

        return { error, after: yield* lifecycle.status(before.project) };
      }),
    );

    expect(result.error.issues).toEqual([{ field: "input NOPE", message: "Unknown input" }]);
    expect(result.after.desired.revision).toBe(1);
  });

  test("a Blueprint change marks the Sandbox out of date without touching it", async () => {
    const at = world();

    at.blueprint("node", "true");

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const before = yield* built({ repository: "https://github.com/o/edit" });

        at.blueprint("node", "true # reformatted? no: the script changed");
        const changed = yield* lifecycle.status(before.project);

        writeFileSync(path.join(at.blueprints, "node.kdl"), 'blueprint "node" schema=2 {}');
        const broken = yield* lifecycle.status(before.project);

        return { before, changed, broken };
      }),
    );

    expect(result.before.outOfDate).toBe(false);
    expect(result.changed.outOfDate).toBe(true);
    expect(result.changed.sandbox).toEqual(result.before.sandbox);
    expect(result.changed.operation).toEqual(result.before.operation);
    // A broken desired Blueprint is a configuration error; the active Sandbox is kept.
    expect(result.broken.outOfDate).toBeNull();
    expect(result.broken.configurationError).toMatch(
      /^Blueprint node: blueprint.schema: Unsupported schema/,
    );
    expect(result.broken.sandbox?.available).toBe(true);
  });

  test("Blueprint discovery reports versions, requirements, issues and usage", async () => {
    const at = world();

    at.blueprint("node", "true", 'input "MODE" default="dev"\n  secret "DATABASE_URL"');
    writeFileSync(path.join(at.blueprints, "bad.kdl"), "blueprint {");

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const status = yield* built({ repository: "https://github.com/o/app" });

        return { status, blueprints: yield* lifecycle.blueprints };
      }),
    );

    expect(result.blueprints).toEqual([
      {
        id: "bad",
        inputs: [],
        secrets: [],
        issues: [expect.objectContaining({ message: expect.stringMatching(/^Invalid KDL/) })],
        projects: [],
      },
      {
        id: "node",
        name: "node",
        version: result.status.captured?.blueprintVersion,
        inputs: [{ name: "MODE", default: "dev", required: false }],
        secrets: ["DATABASE_URL"],
        issues: [],
        projects: [result.status.project],
      },
    ]);
  });
});

describe("ProjectLifecycle fnox status", () => {
  test("reports declared requirement names and profiles, never values", async () => {
    const at = world();

    at.blueprint(
      "node",
      "true",
      'secret "DATABASE_URL"\n  secret "STRIPE_KEY"\n  secret "SENTRY_DSN"',
    );

    const result = await run(
      at,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const status = yield* built({ repository: "https://github.com/o/fnox" });

        return yield* lifecycle.fnoxStatus(status.project);
      }),
    );

    expect(result).toEqual({
      configured: true,
      profile: "default",
      profiles: ["default", "live"],
      requirements: [
        { name: "DATABASE_URL", declared: true },
        { name: "STRIPE_KEY", declared: true },
        { name: "SENTRY_DSN", declared: false },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("plaintext");
  });
});

describe("githubRepository", () => {
  test.each([
    ["https://github.com/o/app", "https://github.com/o/app"],
    ["https://github.com/o/app.git", "https://github.com/o/app"],
    ["https://github.com/o/app/", "https://github.com/o/app"],
  ])("normalizes %s", (url, expected) => {
    expect(githubRepository(url)?.url).toBe(expected);
  });

  test.each([
    "http://github.com/o/app",
    "https://github.com/o",
    "https://github.com/o/app/tree/main",
    "https://x@github.com/o/app",
  ])("refuses %s", (url) => {
    expect(githubRepository(url)).toBeUndefined();
  });
});
