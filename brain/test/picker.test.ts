import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { type Duration, Effect, Layer, Option, Ref, Schedule } from "effect";
import { Headers } from "effect/http";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { ConfigRepoLock, ConfigRepos } from "../src/config-repos/config-repos.ts";
import { SpriteHolds } from "../src/holds/sprite-holds.ts";
import { TaskHolds } from "../src/holds/task-holds.ts";
import { SandboxBaseSetup } from "../src/lifecycle/base-setup.ts";
import { Blueprints } from "../src/lifecycle/blueprints.ts";
import { GitHubRepositories, type GitHubRepository } from "../src/lifecycle/github.ts";
import { DEFAULT_PROJECT_SETUP, ProjectLifecycle } from "../src/lifecycle/lifecycle.ts";
import {
  ProjectPicker,
  pickerMatches,
  pickerPlace,
  pickerTree,
  requestDirectory,
} from "../src/lifecycle/picker.ts";
import { ProjectStore } from "../src/lifecycle/project-store.ts";
import { SandboxProvisioner } from "../src/lifecycle/provisioner.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import { LocalBackend, LocalTransports } from "./files.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "picker-")));
const previousGitConfig = process.env.GIT_CONFIG_GLOBAL;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });

/** A bare repository at `bare` with one commit. */
function upstream(bare: string) {
  const author = `${bare}-author`;

  mkdirSync(path.dirname(bare), { recursive: true });
  git(root, "init", "-q", "--bare", "--initial-branch=main", bare);
  git(root, "clone", "-q", bare, author);
  git(author, "config", "user.email", "test@example.invalid");
  git(author, "config", "user.name", "Test");
  writeFileSync(path.join(author, "README.md"), path.basename(bare));
  git(author, "add", ".");
  git(author, "commit", "-q", "-m", "init");
  git(author, "push", "-q", "-u", "origin", "main");
}

const bare = (fullName: string) => path.join(root, "upstreams", `${fullName}.git`);

beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = path.join(root, "gitconfig");

  // `https://github.com/<owner>/<name>` clones from a local bare repository.
  const names = ["o/app", "o/extra", "o/late", "other/lib", "o/flaky"];

  writeFileSync(
    process.env.GIT_CONFIG_GLOBAL,
    names
      .map((name) => `[url "file://${bare(name)}"]\n  insteadOf = https://github.com/${name}\n`)
      .join(""),
  );

  // `o/flaky` has no upstream until a test makes one, so its first clone fails.
  for (const name of names.filter((each) => each !== "o/flaky")) upstream(bare(name));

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

const repository = (fullName: string, priv = false): GitHubRepository => ({
  fullName,
  url: `https://github.com/${fullName}`,
  private: priv,
  defaultBranch: "main",
});

/** What GitHub lists: public ones, a private one and the skills Config repo. */
const GITHUB = [
  repository("o/app"),
  repository("o/secret", true),
  repository("o/skills"),
  repository("o/flaky"),
  repository("o/late"),
  repository("other/lib"),
];

let worlds = 0;

interface Options {
  readonly provisioner?: Layer.Layer<SandboxProvisioner>;
  readonly openTimeout?: Duration.Input;
}

/** A fresh Brain: Blueprints, Project store, route table and a picker over `<world>/projects`. */
function world(options: Options = {}) {
  const directory = path.join(root, `world-${++worlds}`);
  const blueprints = path.join(directory, "blueprints");
  const projects = path.join(directory, "projects");

  mkdirSync(blueprints, { recursive: true });
  writeFileSync(
    path.join(blueprints, "base.kdl"),
    'blueprint "base" schema=1 {\n  name "Base"\n  install "true"\n}\n',
  );

  const router = SandboxRouter.layer({
    routes: [],
    dataDirectory: path.join(directory, "data"),
  }).pipe(Layer.provide(ProjectRouteStore.layerMemory()));

  const lifecycle = ProjectLifecycle.layer({ projectsRoot: projects }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ProjectStore.layer(path.join(directory, "state", "projects.json")).pipe(
          Layer.provide(NodeFileSystem.layer),
        ),
        Blueprints.layer(blueprints).pipe(Layer.provide(NodeServices.layer)),
        options.provisioner ?? SandboxProvisioner.layerLocal,
        SandboxBaseSetup.layerTest(),
        router,
        TaskHolds.layer().pipe(Layer.provideMerge(Layer.fresh(SpriteHolds.layerMemory))),
        GitHubRepositories.layerTest(GITHUB),
        LocalBackend,
        ConfigRepos.layerTest({
          skills: path.join(root, "home", ".agents"),
          opencode: path.join(directory, "opencode"),
        }).pipe(Layer.provide(ConfigRepoLock.layer), Layer.provide(NodeServices.layer)),
      ),
    ),
    Layer.provideMerge(LocalTransports),
  );

  const layer = ProjectPicker.layer({ root: projects, openTimeout: options.openTimeout }).pipe(
    Layer.provide(NodeFileSystem.layer),
    Layer.provideMerge(lifecycle),
  );

  return { directory, projects, layer };
}

type Services = Layer.Success<ReturnType<typeof world>["layer"]>;

const run = <A, E>(at: ReturnType<typeof world>, effect: Effect.Effect<A, E, Services>) =>
  Effect.runPromise(effect.pipe(Effect.provide(at.layer)));

/** The Project records, as repository URL and operation state. */
const recorded = Effect.flatMap(ProjectLifecycle, (lifecycle) => lifecycle.projects).pipe(
  Effect.map((projects) =>
    projects.map((project) => ({
      project: project.project,
      repository: project.repository,
      state: project.operation?.state,
    })),
  ),
);

/** The records once every build has settled: opening returns at the route, before scripts end. */
const settled = Effect.gen(function* () {
  const lifecycle = yield* ProjectLifecycle;

  for (const project of yield* lifecycle.projects) yield* lifecycle.awaitBuild(project.project);

  return yield* recorded;
});

/** Every picker: the production one over a fresh Brain, and none. */
const contract: readonly [string, () => Layer.Layer<ProjectPicker, unknown>][] = [
  ["layer", () => world().layer],
  ["layerNone", () => ProjectPicker.layerNone],
];

describe.each(contract)("ProjectPicker.%s", (_, layer) => {
  test("leaves paths outside its root to OpenCode, and opens them and its root untouched", async () => {
    const outside = path.join(root, "elsewhere");

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;

        return {
          list: yield* picker.list(outside),
          find: yield* picker.find(outside, { query: "app" }),
          relative: yield* picker.list("o/app"),
          open: yield* picker.open(path.join(outside, "o", "app")).pipe(Effect.exit),
          root: Option.isSome(picker.defaultDirectory)
            ? yield* picker.open(picker.defaultDirectory.value).pipe(Effect.exit)
            : undefined,
        };
      }).pipe(Effect.provide(layer())),
    );

    expect(result.list).toEqual(Option.none());
    expect(result.find).toEqual(Option.none());
    expect(result.relative).toEqual(Option.none());
    expect(result.open._tag).toBe("Success");
    expect(result.root?._tag ?? "Success").toBe("Success");
  });
});

describe("ProjectPicker.layer listing and search", () => {
  test("lists owners, public non-Config repositories and existing Projects, creating nothing", async () => {
    const at = world();

    const result = await run(
      at,
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;
        const lifecycle = yield* ProjectLifecycle;

        const before = {
          root: yield* picker.list(at.projects),
          owner: yield* picker.list(path.join(at.projects, "o")),
          repository: yield* picker.list(path.join(at.projects, "o", "app")),
          inside: yield* picker.list(path.join(at.projects, "o", "app", "src")),
          privateRepository: yield* picker.list(path.join(at.projects, "o", "secret")),
          unknownOwner: yield* picker.list(path.join(at.projects, "nobody")),
          records: yield* recorded,
        };

        // A Project GitHub does not list (any more) still shows under its owner.
        const { project } = yield* lifecycle.create({
          repository: "https://github.com/o/extra",
          ...DEFAULT_PROJECT_SETUP,
        });

        yield* lifecycle.awaitBuild(project);

        return {
          before,
          owner: yield* picker.list(path.join(at.projects, "o")),
          // Routed: the Working copy itself is listed, not the picker's empty folder.
          routed: yield* picker.list(path.join(at.projects, "o", "extra")),
        };
      }),
    );

    expect(result.before).toEqual({
      root: Option.some(["o", "other"]),
      owner: Option.some(["app", "flaky", "late"]),
      repository: Option.some([]),
      inside: Option.none(),
      privateRepository: Option.none(),
      unknownOwner: Option.none(),
      records: [],
    });
    expect(result.owner).toEqual(Option.some(["app", "extra", "flaky", "late"]));
    expect(result.routed).toEqual(Option.none());
  });

  test("finds repository folders by name from the root and from an owner", async () => {
    const at = world();

    const result = await run(
      at,
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;

        return {
          lib: yield* picker.find(at.projects, { query: "lib", type: "directory" }),
          scoped: yield* picker.find(at.projects, { query: "other/l" }),
          owner: yield* picker.find(path.join(at.projects, "o"), { query: "ap" }),
          files: yield* picker.find(at.projects, { query: "app", type: "file" }),
          all: yield* picker.find(path.join(at.projects, "o"), { query: "", limit: 2 }),
          records: yield* recorded,
        };
      }),
    );

    expect(result).toEqual({
      lib: Option.some(["other/lib/"]),
      scoped: Option.some(["other/lib/"]),
      owner: Option.some(["app/"]),
      files: Option.some([]),
      all: Option.some(["app/", "flaky/"]),
      records: [],
    });
  });
});

describe("ProjectPicker.layer opening", () => {
  test("opening a public repository creates its Project once, however many opens wait", async () => {
    const at = world();
    const directory = path.join(at.projects, "o", "app");

    const result = await run(
      at,
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;
        const router = yield* SandboxRouter;

        // The app opens a folder with several requests at once, some inside it.
        yield* Effect.all(
          [
            picker.open(directory),
            picker.open(directory),
            picker.open(path.join(directory, "src")),
          ],
          { concurrency: "unbounded" },
        );

        yield* picker.open(directory);

        return {
          routed: yield* router.sandboxFor(directory),
          records: yield* settled,
        };
      }),
    );

    expect(result.routed).toMatch(/^sbx-app-/);
    expect(result.records).toEqual([
      { project: expect.any(String), repository: "https://github.com/o/app", state: "succeeded" },
    ]);
    expect(existsSync(path.join(directory, "README.md"))).toBe(true);
  });

  test("refuses private, unknown and Config repositories and owner folders at once, creating nothing", async () => {
    const at = world();

    const result = await run(
      at,
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;

        const open = (relative: string) =>
          picker.open(path.join(at.projects, relative)).pipe(Effect.flip);

        return {
          secret: yield* open("o/secret"),
          unknown: yield* open("nobody/thing"),
          config: yield* open("o/skills"),
          owner: yield* open("o"),
          records: yield* recorded,
        };
      }),
    );

    expect(result.secret).toMatchObject({
      outcome: "unavailable",
      directory: path.join(at.projects, "o", "secret"),
      reason:
        "o/secret is not one of your public GitHub repositories; private repositories cannot be opened yet",
    });
    expect(result.unknown.outcome).toBe("unavailable");
    expect(result.config.outcome).toBe("unavailable");
    expect(result.owner).toMatchObject({
      outcome: "unavailable",
      reason: `${path.join(at.projects, "o")} is an owner folder; open one of its repositories`,
    });
    expect(result.records).toEqual([]);
  });

  test("answers still building at its limit, and reopening waits on the same create", async () => {
    const release = await Effect.runPromise(Ref.make(false));

    // Sandbox creation waits until the test releases it.
    const gated = Layer.effect(
      SandboxProvisioner,
      Effect.gen(function* () {
        const local = yield* SandboxProvisioner;

        return SandboxProvisioner.of({
          ...local,
          create: (name) =>
            Ref.get(release).pipe(
              Effect.repeat({ while: (open) => !open, schedule: Schedule.spaced("20 millis") }),
              Effect.andThen(local.create(name)),
            ),
        });
      }),
    ).pipe(Layer.provide(SandboxProvisioner.layerLocal));

    const at = world({ provisioner: gated, openTimeout: "200 millis" });
    const directory = path.join(at.projects, "o", "late");

    const result = await run(
      at,
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;
        const first = yield* picker.open(directory).pipe(Effect.flip);
        const second = yield* picker.open(directory).pipe(Effect.flip);
        const waiting = yield* recorded;

        yield* Ref.set(release, true);

        return {
          first,
          second,
          waiting,
          reopened: yield* picker.open(directory).pipe(Effect.exit),
        };
      }),
    );

    expect(result.first).toMatchObject({
      outcome: "building",
      reason: "o/late is still being set up; open it again to keep waiting.",
    });
    expect(result.second.outcome).toBe("building");
    expect(result.waiting).toEqual([
      { project: expect.any(String), repository: "https://github.com/o/late", state: "running" },
    ]);
    expect(result.reopened._tag).toBe("Success");
  });

  test("reopening a failed create destroys its Sandbox, drops its record and creates again", async () => {
    const destroyed: string[] = [];

    const recording = Layer.effect(
      SandboxProvisioner,
      Effect.gen(function* () {
        const local = yield* SandboxProvisioner;

        return SandboxProvisioner.of({
          ...local,
          destroy: (name) =>
            Effect.sync(() => destroyed.push(name)).pipe(Effect.andThen(local.destroy(name))),
        });
      }),
    ).pipe(Layer.provide(SandboxProvisioner.layerLocal));

    const at = world({ provisioner: recording });
    const directory = path.join(at.projects, "o", "flaky");

    const result = await run(
      at,
      Effect.gen(function* () {
        const picker = yield* ProjectPicker;
        const failed = yield* picker.open(directory).pipe(Effect.flip);
        const after = yield* recorded;

        // The repository becomes clonable; reopening starts over.
        upstream(bare("o/flaky"));

        yield* picker.open(directory);

        return { failed, after, records: yield* settled };
      }),
    );

    expect(result.failed.outcome).toBe("failed");
    expect(result.failed.reason).toMatch(
      /^Creating o\/flaky failed: Failed during checkout: The repository could not be cloned/,
    );
    expect(result.after).toEqual([
      { project: expect.any(String), repository: "https://github.com/o/flaky", state: "failed" },
    ]);
    expect(destroyed).toEqual([expect.stringMatching(/^sbx-flaky-/)]);
    expect(result.records).toEqual([
      { project: expect.any(String), repository: "https://github.com/o/flaky", state: "succeeded" },
    ]);
    expect(result.records[0]?.project).not.toBe(result.after[0]?.project);
    expect(existsSync(path.join(directory, "README.md"))).toBe(true);
  });
});

describe("picker paths", () => {
  test("places paths under the root", () => {
    expect(pickerPlace("/projects", "/projects")).toEqual({ kind: "root" });
    expect(pickerPlace("/projects", "/projects/o/")).toEqual({ kind: "owner", owner: "o" });
    expect(pickerPlace("/projects", "/projects/o/r/src")).toEqual({
      kind: "repository",
      owner: "o",
      name: "r",
      directory: "/projects/o/r",
      exact: false,
    });
    expect(pickerPlace("/projects", "/projectsx/o")).toBeUndefined();
    expect(pickerPlace("/projects", "/srv/brain")).toBeUndefined();
    expect(pickerPlace("/projects", "o/r")).toBeUndefined();
  });

  test("matches repository names before looser matches", () => {
    const tree = pickerTree(["o/app", "o/mapper", "x/a-p-p", "o/app"]);

    expect(tree).toEqual({ o: ["app", "mapper"], x: ["a-p-p"] });
    expect(pickerMatches(tree, { kind: "root" }, "app", 10)).toEqual([
      "o/app/",
      "o/mapper/",
      "x/a-p-p/",
    ]);
  });

  test("reads a request's Location as OpenCode does: the query first, then the header", () => {
    const request = (url: string, headers: Record<string, string> = {}) =>
      requestDirectory(url, Headers.fromInput(headers));

    expect(request("/api/location")).toBeUndefined();
    expect(
      request("/api/fs/list?location%5Bdirectory%5D=%2Fprojects%2Fo%2Fapp", {
        "x-opencode-directory": "/elsewhere",
      }),
    ).toBe("/projects/o/app");
    expect(
      request("/api/location", { "x-opencode-directory": encodeURIComponent("/projects/o/a b") }),
    ).toBe("/projects/o/a b");
  });
});
