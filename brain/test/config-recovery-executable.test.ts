import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { recover } from "../bin/brain-recover.mjs";

const roots: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const recovery = path.resolve(import.meta.dirname, "../bin/brain-recover.mjs");
const bootId = "00000000-0000-4000-8000-000000000000";

type Paths = { readonly skills: string; readonly opencode: string; readonly state: string };

function fixture(
  layout: (root: string) => Paths = (root) => ({
    skills: path.join(root, "skills"),
    opencode: path.join(root, "opencode"),
    state: path.join(root, "state"),
  }),
) {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-recovery-cli-"));
  roots.push(root);

  const paths = layout(root);

  mkdirSync(paths.state, { recursive: true });
  const revisions = { skills: "", opencode: "" };

  for (const kind of ["skills", "opencode"] as const) {
    const dir = paths[kind];
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "--initial-branch=main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.invalid");
    writeFileSync(path.join(dir, "file"), "verified\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "verified");
    revisions[kind] = git(dir, "rev-parse", "HEAD");
    writeFileSync(path.join(dir, "file"), "unpublished\n");
    git(dir, "commit", "-am", "unpublished");
    writeFileSync(path.join(dir, "file"), "staged\n");
    git(dir, "add", ".");
    writeFileSync(path.join(dir, "file"), "unstaged\n");
    writeFileSync(path.join(dir, "new"), "untracked\n");
  }

  return {
    root,
    paths,
    revisions,
    marker: path.join(root, "restarted"),
    stopped: path.join(root, "stopped"),
  };
}

type Revisions = { readonly skills: string | null; readonly opencode: string | null };

/** Publishes a recovery target as User confirmation does: revisions with the roots they belong to. */
function publish(
  f: ReturnType<typeof fixture>,
  revisions: Revisions = f.revisions,
  roots = { skills: f.paths.skills, opencode: f.paths.opencode },
) {
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v2.json"),
    JSON.stringify({ version: 2, verified: true, bootId, revisions, roots }),
  );
}

function run(f: ReturnType<typeof fixture>) {
  const code = `import {recover} from ${JSON.stringify(new URL(`file://${recovery}`).href)}; import {writeFileSync} from "node:fs"; recover(${JSON.stringify(f.paths.state)}, {stop: () => writeFileSync(${JSON.stringify(f.stopped)}, "stop"), restart: () => writeFileSync(${JSON.stringify(f.marker)}, "restart")});`;

  return execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    stdio: "pipe",
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("standalone process restores both repos with no server and retains every edit", () => {
  const f = fixture();

  const heads = Object.fromEntries(
    (["skills", "opencode"] as const).map((kind) => [
      kind,
      git(f.paths[kind], "rev-parse", "HEAD"),
    ]),
  );

  publish(f);
  run(f);
  expect(existsSync(f.stopped)).toBe(true);
  expect(existsSync(f.marker)).toBe(true);

  for (const kind of ["skills", "opencode"] as const) {
    const dir = f.paths[kind];
    expect(git(dir, "rev-parse", "HEAD")).toBe(f.revisions[kind]);

    const branch = git(
      dir,
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads/recovery-rescue-*",
    );

    expect(git(dir, "rev-parse", branch)).toBe(heads[kind]);
    const stash = git(dir, "for-each-ref", "--format=%(refname)", "refs/brain-recovery/");
    git(dir, "checkout", branch);
    git(dir, "stash", "apply", "--index", stash);
    expect(git(dir, "show", ":file")).toBe("staged");
    expect(readFileSync(path.join(dir, "file"), "utf8")).toBe("unstaged\n");
    expect(readFileSync(path.join(dir, "new"), "utf8")).toBe("untracked\n");
  }
});

test("legacy, invalid and inaccessible checkpoints refuse before restart or checkout", () => {
  const f = fixture();
  writeFileSync(
    path.join(f.paths.state, "known-good.json"),
    JSON.stringify({ revisions: f.revisions }),
  );
  expect(() => run(f)).toThrow();

  // A v1 checkpoint has no roots; it is never guessed at or migrated.
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
  expect(() => run(f)).toThrow();
  const roots = { skills: f.paths.skills, opencode: f.paths.opencode };

  for (const checkpoint of [
    { version: 2, verified: false, bootId, revisions: f.revisions, roots },
    { version: 2, verified: true, bootId, revisions: f.revisions },
    {
      version: 2,
      verified: true,
      bootId,
      revisions: { ...f.revisions, opencode: "0".repeat(40) },
      roots,
    },
    { version: 2, verified: true, bootId, revisions: { ...f.revisions, opencode: null }, roots },
    { version: 2, verified: true, bootId, revisions: f.revisions, roots: { ...roots, extra: "x" } },
  ]) {
    writeFileSync(
      path.join(f.paths.state, "verified-checkpoint-v2.json"),
      JSON.stringify(checkpoint),
    );
    expect(() => run(f)).toThrow();
    expect(existsSync(f.marker)).toBe(false);
    expect(existsSync(f.stopped)).toBe(false);
    expect(readFileSync(path.join(f.paths.skills, "file"), "utf8")).toBe("unstaged\n");
    expect(git(f.paths.skills, "branch", "--list", "recovery-rescue-*")).toBe("");
  }
});

test("a failed restart leaves original commits and edits reachable in rescue refs", () => {
  const f = fixture();
  const head = git(f.paths.skills, "rev-parse", "HEAD");
  publish(f);
  expect(() =>
    recover(f.paths.state, {
      stop: () => {},
      restart: () => {
        throw new Error("service unavailable");
      },
    }),
  ).toThrow();
  expect(existsSync(path.join(f.paths.state, "recovery-pins", "skills.json"))).toBe(true);

  const branch = git(
    f.paths.skills,
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads/recovery-rescue-*",
  );

  const stash = git(f.paths.skills, "for-each-ref", "--format=%(refname)", "refs/brain-recovery/");
  expect(git(f.paths.skills, "rev-parse", branch)).toBe(head);
  git(f.paths.skills, "checkout", branch);
  git(f.paths.skills, "stash", "apply", "--index", stash);
  expect(readFileSync(path.join(f.paths.skills, "new"), "utf8")).toBe("untracked\n");
});

test("stops the Service before any stash or checkout", () => {
  const f = fixture();
  publish(f);
  let stopped = false;
  recover(f.paths.state, {
    stop: () => {
      expect(readFileSync(path.join(f.paths.skills, "file"), "utf8")).toBe("unstaged\n");
      expect(git(f.paths.skills, "branch", "--list", "recovery-rescue-*")).toBe("");
      stopped = true;
    },
    restart: () => {
      expect(stopped).toBe(true);
      expect(git(f.paths.skills, "rev-parse", "HEAD")).toBe(f.revisions.skills);
    },
  });
});

test("a stop failure makes no mutations and still attempts restart", () => {
  const f = fixture();
  publish(f);
  expect(() =>
    recover(f.paths.state, {
      stop: () => {
        throw new Error("unknown stop state");
      },
      restart: () => writeFileSync(f.marker, "restart"),
    }),
  ).toThrow();
  expect(existsSync(f.marker)).toBe(true);
  expect(existsSync(path.join(f.paths.state, "recovery-pins"))).toBe(false);
  expect(git(f.paths.skills, "branch", "--list", "recovery-rescue-*")).toBe("");
  expect(readFileSync(path.join(f.paths.skills, "file"), "utf8")).toBe("unstaged\n");
});

test("pin failure attempts restart and preserves the original error if restart fails too", () => {
  const f = fixture();
  publish(f);
  writeFileSync(path.join(f.paths.state, "recovery-pins"), "not a directory");
  let restartAttempted = false;

  const operation = () =>
    recover(f.paths.state, {
      stop: () => {},
      restart: () => {
        restartAttempted = true;
        throw new Error("restart secret");
      },
    });

  try {
    operation();
    expect.unreachable("recovery should fail");
  } catch (error) {
    expect(error).toBeInstanceOf(AggregateError);

    if (!(error instanceof AggregateError)) throw error;
    expect(String(error.cause)).toContain("EEXIST");
    expect(error.errors.map(String)).toEqual([
      expect.stringContaining("EEXIST"),
      "Error: restart secret",
    ]);
  }

  expect(restartAttempted).toBe(true);
  expect(readFileSync(path.join(f.paths.skills, "file"), "utf8")).toBe("unstaged\n");
  expect(git(f.paths.skills, "branch", "--list", "recovery-rescue-*")).toBe("");
});

test("checkout refusal attempts restart and retains rescue refs, edits and pins", () => {
  const f = fixture();
  const dir = f.paths.skills;
  git(dir, "stash", "push", "--include-untracked");
  git(dir, "checkout", "--detach", f.revisions.skills);
  writeFileSync(path.join(dir, "collision"), "target\n");
  git(dir, "add", "collision");
  git(dir, "commit", "-m", "target collision");
  const target = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "main");
  git(dir, "stash", "pop", "--index");
  writeFileSync(path.join(f.root, "ignore"), "collision\n");
  git(dir, "config", "core.excludesfile", path.join(f.root, "ignore"));
  writeFileSync(path.join(dir, "collision"), "preserve\n");
  publish(f, { ...f.revisions, skills: target });
  expect(() =>
    recover(f.paths.state, { stop: () => {}, restart: () => writeFileSync(f.marker, "restart") }),
  ).toThrow();
  expect(existsSync(f.marker)).toBe(true);
  expect(readFileSync(path.join(dir, "collision"), "utf8")).toBe("preserve\n");
  expect(git(dir, "branch", "--list", "recovery-rescue-*")).toContain("recovery-rescue-");
  expect(git(dir, "for-each-ref", "--format=%(refname)", "refs/brain-recovery/")).toContain(
    "refs/brain-recovery/",
  );
  expect(existsSync(path.join(f.paths.state, "recovery-pins", "skills.json"))).toBe(true);
});

/** The dogfood release layout: a Brain Service with its own XDG config home. */
const dogfoodLayout = (root: string): Paths => ({
  skills: path.join(root, "home", ".agents"),
  opencode: path.join(root, "home", ".config", "remote-opencode-dogfood", "opencode"),
  state: path.join(root, "srv", "brain", "config-state"),
});

/**
 * Installs the recovery scripts as a release reached through two symlinks
 * (`~/remote-opencode -> ~/remote-opencode-runtime -> releases/<digest>`), puts a recording
 * `sprite-env` first on PATH, and runs the fixed entrypoint with no arguments, as Sprites exec does.
 */
function runInstalled(
  f: ReturnType<typeof fixture>,
  service: { readonly refuseStop?: boolean; readonly status?: string } = {},
) {
  const release = path.join(f.root, "home", "remote-opencode-releases", "digest", "brain", "bin");
  mkdirSync(release, { recursive: true });

  for (const file of ["brain-recover.mjs", "recovery-git.mjs"])
    copyFileSync(path.join(path.dirname(recovery), file), path.join(release, file));
  symlinkSync(
    path.join(f.root, "home", "remote-opencode-releases", "digest"),
    path.join(f.root, "home", "remote-opencode-runtime"),
  );
  symlinkSync(
    path.join(f.root, "home", "remote-opencode-runtime"),
    path.join(f.root, "home", "remote-opencode"),
  );

  const bin = path.join(f.root, "bin");
  const calls = path.join(f.root, "sprite-env-calls");
  mkdirSync(bin);
  // Like the real CLI, `stop` of a Service that is not running exits 22 ("409").
  writeFileSync(
    path.join(bin, "sprite-env"),
    [
      "#!/bin/sh",
      `echo "$*" >> ${JSON.stringify(calls)}`,
      service.refuseStop
        ? 'if [ "$2" = stop ]; then echo "service is not running"; exit 22; fi'
        : "",
      `if [ "$2" = get ]; then printf '%s\\n' '{"name":"brain","state":{"name":"brain","status":"${service.status ?? "running"}"}}'; fi`,
      "",
    ].join("\n"),
  );
  chmodSync(path.join(bin, "sprite-env"), 0o755);

  const result = spawnSync(
    process.execPath,
    [path.join(f.root, "home", "remote-opencode", "brain", "bin", "brain-recover.mjs")],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: path.join(f.root, "home"),
        BRAIN_DIRECTORY: path.dirname(f.paths.state),
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      },
    },
  );

  return {
    status: result.status,
    stderr: result.stderr,
    calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [],
  };
}

/** Removes one installed release so the next `runInstalled` installs afresh. */
function uninstall(f: ReturnType<typeof fixture>) {
  rmSync(path.join(f.root, "home", "remote-opencode"));
  rmSync(path.join(f.root, "home", "remote-opencode-runtime"));
  rmSync(path.join(f.root, "home", "remote-opencode-releases"), { recursive: true });
  rmSync(path.join(f.root, "bin"), { recursive: true });
  rmSync(path.join(f.root, "sprite-env-calls"), { force: true });
}

test("the installed entrypoint recovers through a symlinked release at the verified Config roots", () => {
  const f = fixture(dogfoodLayout);
  publish(f);

  const result = runInstalled(f);

  expect(result.status).toBe(0);
  expect(result.calls).toEqual(["services stop brain", "services restart brain"]);

  for (const kind of ["skills", "opencode"] as const) {
    expect(git(f.paths[kind], "rev-parse", "HEAD")).toBe(f.revisions[kind]);
    expect(git(f.paths[kind], "branch", "--show-current")).toMatch(/^recovery-active-/);
    expect(existsSync(path.join(f.paths.state, "recovery-pins", `${kind}.json`))).toBe(true);
  }
});

test("the installed entrypoint refuses unbound or invalid Config roots before stopping", () => {
  const f = fixture(dogfoodLayout);

  // A v1 checkpoint beside a separate layout file is not one verified target.
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
  writeFileSync(
    path.join(f.paths.state, "config-layout-v1.json"),
    JSON.stringify({ version: 1, skills: f.paths.skills, opencode: f.paths.opencode }),
  );

  for (const roots of [
    undefined,
    { skills: f.paths.skills, opencode: "relative/opencode" },
    { skills: f.paths.skills, opencode: `${f.paths.opencode}/../opencode` },
    { skills: f.paths.skills, opencode: f.paths.skills },
    { skills: f.paths.skills, opencode: path.join(f.paths.state, "opencode") },
    // The filesystem root contains every other root.
    { skills: "/", opencode: f.paths.opencode },
    { skills: f.paths.skills, opencode: "/" },
  ]) {
    rmSync(path.join(f.paths.state, "verified-checkpoint-v2.json"), { force: true });

    if (roots) publish(f, f.revisions, roots);
    const result = runInstalled(f);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Brain recovery failed");
    expect(result.calls).toEqual([]);
    expect(readFileSync(path.join(f.paths.opencode, "file"), "utf8")).toBe("unstaged\n");
    expect(git(f.paths.opencode, "branch", "--list", "recovery-rescue-*")).toBe("");
    uninstall(f);
  }
});

test.each([
  ["the OpenCode root inside the skills root", "skills/opencode", "skills"],
  ["the skills root inside the OpenCode root", "opencode", "opencode/skills"],
])("the installed entrypoint refuses %s before stopping", (_name, opencode, skills) => {
  // Two real, verified repos: only the nesting of their roots makes the target invalid.
  const f = fixture((root) => ({
    skills: path.join(root, skills),
    opencode: path.join(root, opencode),
    state: path.join(root, "srv", "brain", "config-state"),
  }));

  publish(f);

  const result = runInstalled(f);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Brain recovery failed");
  expect(result.calls).toEqual([]);

  for (const kind of ["skills", "opencode"] as const) {
    expect(git(f.paths[kind], "branch", "--list", "recovery-rescue-*")).toBe("");
    expect(git(f.paths[kind], "branch", "--show-current")).toBe("main");
  }

  expect(existsSync(path.join(f.paths.state, "recovery-pins"))).toBe(false);
});

test("a crashed Service that exhausted its restarts counts as stopped, a running one does not", () => {
  const f = fixture(dogfoodLayout);
  publish(f);

  const running = runInstalled(f, { refuseStop: true, status: "running" });

  expect(running.status).toBe(1);
  expect(running.calls).toEqual([
    "services stop brain",
    "services get brain",
    "services restart brain",
  ]);
  expect(git(f.paths.opencode, "branch", "--list", "recovery-rescue-*")).toBe("");
  expect(existsSync(path.join(f.paths.state, "recovery-pins"))).toBe(false);
  uninstall(f);

  const failed = runInstalled(f, { refuseStop: true, status: "failed" });

  expect(failed.status).toBe(0);
  expect(failed.calls).toEqual([
    "services stop brain",
    "services get brain",
    "services restart brain",
  ]);

  for (const kind of ["skills", "opencode"] as const)
    expect(git(f.paths[kind], "rev-parse", "HEAD")).toBe(f.revisions[kind]);
});
