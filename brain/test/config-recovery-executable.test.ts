import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { recover } from "../bin/brain-recover.mjs";

const roots: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const recovery = path.resolve(import.meta.dirname, "../bin/brain-recover.mjs");
const bootId = "00000000-0000-4000-8000-000000000000";

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-recovery-cli-"));
  roots.push(root);

  const paths = {
    skills: path.join(root, "skills"),
    opencode: path.join(root, "opencode"),
    state: path.join(root, "state"),
  };

  mkdirSync(paths.state);
  const revisions = { skills: "", opencode: "" };

  for (const kind of ["skills", "opencode"] as const) {
    const dir = paths[kind];
    mkdirSync(dir);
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

function run(f: ReturnType<typeof fixture>) {
  const code = `import {recover} from ${JSON.stringify(new URL(`file://${recovery}`).href)}; import {writeFileSync} from "node:fs"; recover(${JSON.stringify(f.paths)}, {stop: () => writeFileSync(${JSON.stringify(f.stopped)}, "stop"), restart: () => writeFileSync(${JSON.stringify(f.marker)}, "restart")});`;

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

  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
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

  for (const checkpoint of [
    { version: 1, verified: false, bootId, revisions: f.revisions },
    { version: 1, verified: true, bootId, revisions: { ...f.revisions, opencode: "0".repeat(40) } },
    { version: 1, verified: true, bootId, revisions: { ...f.revisions, opencode: null } },
  ]) {
    writeFileSync(
      path.join(f.paths.state, "verified-checkpoint-v1.json"),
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
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
  expect(() =>
    recover(f.paths, {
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
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
  let stopped = false;
  recover(f.paths, {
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
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
  expect(() =>
    recover(f.paths, {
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
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({ version: 1, verified: true, bootId, revisions: f.revisions }),
  );
  writeFileSync(path.join(f.paths.state, "recovery-pins"), "not a directory");
  let restartAttempted = false;

  const operation = () =>
    recover(f.paths, {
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
  writeFileSync(
    path.join(f.paths.state, "verified-checkpoint-v1.json"),
    JSON.stringify({
      version: 1,
      verified: true,
      bootId,
      revisions: { ...f.revisions, skills: target },
    }),
  );
  expect(() =>
    recover(f.paths, { stop: () => {}, restart: () => writeFileSync(f.marker, "restart") }),
  ).toThrow();
  expect(existsSync(f.marker)).toBe(true);
  expect(readFileSync(path.join(dir, "collision"), "utf8")).toBe("preserve\n");
  expect(git(dir, "branch", "--list", "recovery-rescue-*")).toContain("recovery-rescue-");
  expect(git(dir, "for-each-ref", "--format=%(refname)", "refs/brain-recovery/")).toContain(
    "refs/brain-recovery/",
  );
  expect(existsSync(path.join(f.paths.state, "recovery-pins", "skills.json"))).toBe(true);
});
