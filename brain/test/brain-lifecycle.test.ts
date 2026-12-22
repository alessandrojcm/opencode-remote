import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

let h: Harness;
let projectsRoot = "";

beforeAll(async () => {
  const env: Record<string, string> = {};

  h = await startHarness(
    ({ root }) => {
      // The repository a Project is created from, reached through an isolated URL rewrite.
      const bare = path.join(root, "app.git");
      const author = path.join(root, "app-author");

      git(root, "init", "-q", "--bare", "--initial-branch=main", bare);
      git(root, "clone", "-q", bare, author);
      git(author, "config", "user.email", "test@example.invalid");
      git(author, "config", "user.name", "Test");
      writeFileSync(path.join(author, "README.md"), "app\n");
      writeFileSync(
        path.join(author, "fnox.toml"),
        '[secrets]\nDATABASE_URL = { default = "dev" }\n',
      );
      git(author, "add", ".");
      git(author, "commit", "-q", "-m", "init");
      git(author, "push", "-q", "-u", "origin", "main");
      env.GIT_CONFIG_GLOBAL = path.join(root, "gitconfig");
      writeFileSync(
        env.GIT_CONFIG_GLOBAL,
        `[url "file://${bare}"]\n  insteadOf = https://github.com/o/app\n`,
      );

      const blueprints = path.join(root, "config", "opencode", "blueprints");

      mkdirSync(blueprints, { recursive: true });
      writeFileSync(
        path.join(blueprints, "node.kdl"),
        `blueprint "node" schema=1 {
  name "Node"
  input "MODE" default="dev"
  secret "DATABASE_URL"
  install "printf %s \\"$BP_MODE\\" > ${path.join(root, "installed")}"
}
`,
      );

      // The pinned fnox is already on the fake Sandbox, so base setup does not download it.
      const fnox = execFileSync("sh", ["-c", "command -v fnox"], { encoding: "utf8" }).trim();

      mkdirSync(path.join(root, "home", ".local", "bin"), { recursive: true });
      symlinkSync(fnox, path.join(root, "home", ".local", "bin", "fnox"));

      projectsRoot = path.join(root, "created");
      env.BRAIN_PROJECTS_ROOT = projectsRoot;
      env.BRAIN_SANDBOX_PROVISIONER = "local";
    },
    { env },
  );
}, 60000);

afterAll(() => h?.stop());

const call = (method: string, input: Schema.Json = {}) =>
  h.request("POST", `/api/rpc/brain.lifecycle/${method}`, {
    directory: h.brainDirectory,
    body: { input },
  });

const Status = Schema.Struct({
  output: Schema.Struct({
    project: Schema.Struct({
      project: Schema.String,
      directory: Schema.String,
      sandbox: Schema.NullOr(Schema.Struct({ name: Schema.String, available: Schema.Boolean })),
      operation: Schema.Struct({ state: Schema.String, stage: Schema.String }),
      warnings: Schema.Array(Schema.String),
      outOfDate: Schema.NullOr(Schema.Boolean),
    }),
  }),
});

async function status(project: string) {
  const response = await call("status", { project });

  expect(response.status, response.text).toBe(200);

  return Schema.decodeUnknownSync(Status)(response.body).output.project;
}

async function settled(project: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const current = await status(project);

    if (current.operation.state !== "running") return current;

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error("build did not settle");
}

/** Whether Project-scoped Brain RPCs accept the directory as a routed Project. */
const authorized = async (directory: string) => {
  const response = await h.request("POST", "/api/rpc/brain.secrets/list", {
    directory: h.brainDirectory,
    body: { input: { directory } },
  });

  expect(response.status).toBe(200);

  return (
    Schema.decodeUnknownSync(
      Schema.Struct({
        output: Schema.Struct({
          names: Schema.Array(Schema.String),
          error: Schema.optional(Schema.String),
        }),
      }),
    )(response.body).output.error !== "Project is not authorized"
  );
};

describe("brain.lifecycle through the emitted Brain", () => {
  let project = "";

  test("refuses an invalid Project before creating anything", async () => {
    const response = await call("create", {
      repository: "https://github.com/o/app",
      blueprint: "node",
      inputs: { UNKNOWN: "x" },
      script: "",
    });

    expect(response.body).toEqual({
      output: {
        ok: false,
        error: "The Project setup is invalid",
        issues: [{ field: "input UNKNOWN", message: "Unknown input" }],
      },
    });
  });

  test("prepares the Sandbox template on request", async () => {
    const response = await call("prepareTemplate");

    expect(response.status, response.text).toBe(200);
    // The local provisioner has no template: nothing to build.
    expect(response.body).toEqual({ output: { ok: true, checkpoint: "local", built: false } });
  });

  test("creates a Project whose routed Working copy is on its new Sandbox", async () => {
    const response = await call("create", {
      repository: "https://github.com/o/app",
      blueprint: "node",
      inputs: { MODE: "web" },
      script: "test -f README.md",
    });

    expect(response.status, response.text).toBe(200);

    const created = Schema.decodeUnknownSync(
      Schema.Struct({
        output: Schema.Struct({ ok: Schema.Literal(true), project: Schema.String }),
      }),
    )(response.body);

    project = created.output.project;

    const done = await settled(project);
    const directory = path.join(projectsRoot, "o", "app");

    expect(done).toMatchObject({
      directory,
      operation: { state: "succeeded", stage: "setup" },
      sandbox: { available: true },
      warnings: [],
      outOfDate: false,
    });
    expect(readFileSync(path.join(h.root, "installed"), "utf8")).toBe("web");
    expect(existsSync(path.join(directory, "README.md"))).toBe(true);
    expect(await authorized(directory)).toBe(true);

    // Base setup, the Blueprint and the clone went to the new Sandbox, not another one.
    const sandbox = done.sandbox?.name ?? "";

    const lines = h.fake
      .calls()
      .filter((call) => call.host === sandbox)
      .map((call) => call.line);

    expect(lines.some((line) => line.includes("remote-opencode-fs-agent"))).toBe(true);
    expect(lines.some((line) => line.includes("git clone"))).toBe(true);
    expect(readFileSync(path.join(h.root, "home", ".bash_profile"), "utf8")).toContain(
      "fnox activate bash",
    );
  });

  test("reports fnox requirement names without values", async () => {
    const response = await call("fnoxStatus", { project });

    expect(response.body).toEqual({
      output: {
        configured: true,
        profile: "default",
        profiles: ["default"],
        requirements: [{ name: "DATABASE_URL", declared: true }],
      },
    });
  });

  test("a restart keeps the Project, its route and its setup", async () => {
    await h.restart();

    const after = await status(project);

    expect(after).toMatchObject({
      operation: { state: "succeeded" },
      sandbox: { available: true },
    });
    expect(await authorized(after.directory)).toBe(true);
  });

  test("the project picker opens at the Projects root and lists Projects there", async () => {
    // No Location: the picker's root. The fixture has no GitHub Connector, so only the existing
    // Project shows, as an owner folder and a repository folder.
    const located = await h.request("GET", "/api/location");

    expect(located.status, located.text).toBe(200);
    expect(located.body).toMatchObject({ directory: projectsRoot });

    const paths = async (pathname: string) => {
      const response = await h.request("GET", pathname);

      expect(response.status, response.text).toBe(200);

      return Schema.decodeUnknownSync(
        Schema.Struct({
          location: Schema.Struct({ directory: Schema.String }),
          data: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String })),
        }),
      )(response.body);
    };

    const owners = await paths(`/api/fs/list?path=${encodeURIComponent(projectsRoot)}`);

    expect(owners).toEqual({
      location: expect.objectContaining({ directory: projectsRoot }),
      data: [{ path: "o/", type: "directory" }],
    });

    const repositories = await paths(
      `/api/fs/list?path=${encodeURIComponent(path.join(projectsRoot, "o"))}`,
    );

    expect(repositories.data).toEqual([{ path: "o/app/", type: "directory" }]);

    // The routed Working copy lists its real files.
    const working = await paths(
      `/api/fs/list?path=${encodeURIComponent(path.join(projectsRoot, "o", "app"))}`,
    );

    expect(working.data).toContainEqual({ path: "o/app/README.md", type: "file" });

    const found = await paths("/api/fs/find?query=ap&type=directory");

    expect(found.data).toEqual([{ path: "o/app/", type: "directory" }]);
  });

  test("opening a repository that cannot be created fails at once and creates nothing", async () => {
    const directory = path.join(projectsRoot, "o", "private");
    const before = await call("projects");
    const opened = await h.request("GET", "/api/location", { directory });

    expect(opened.status).toBe(404);
    expect(opened.body).toMatchObject({
      location: { directory },
      message: expect.stringMatching(/^o\/private cannot be opened: /),
    });
    expect((await call("projects")).body).toEqual(before.body);
    expect(existsSync(directory)).toBe(false);
  });

  test("an unauthenticated open never reaches the picker: OpenCode answers 401, nothing is created", async () => {
    const directory = path.join(projectsRoot, "o", "fresh");
    const before = await call("projects");
    const calls = h.fake.calls().length;

    for (const credentials of [{ auth: false }, { password: "wrong" }] as const) {
      const opened = await h.request("GET", "/api/location", { directory, ...credentials });

      // The picker's own refusal would be a 404 naming the repository.
      expect(opened.status, opened.text).toBe(401);
      expect(opened.body).toMatchObject({ message: "Authentication required" });
    }

    expect((await call("projects")).body).toEqual(before.body);
    expect(h.fake.calls().length).toBe(calls);
    expect(h.output()).not.toContain("creating a Project opened from the picker");
    expect(existsSync(directory)).toBe(false);
  });

  test("answers only at the Brain's RPC Location", async () => {
    const response = await h.request("POST", "/api/rpc/brain.lifecycle/projects", {
      directory: h.projects.a,
      body: { input: {} },
    });

    expect(response.status).not.toBe(200);
  });
});
