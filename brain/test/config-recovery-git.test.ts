import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
// The recovery primitive is deliberately runnable without the Brain or its dependencies.
import { restoreRepositories } from "../bin/recovery-git.mjs";

const roots: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function repo(root: string, name: string) {
  const directory = path.join(root, name);
  mkdirSync(directory);
  git(directory, "init", "--initial-branch=main");
  git(directory, "config", "user.name", "Test");
  git(directory, "config", "user.email", "test@example.invalid");
  writeFileSync(path.join(directory, "tracked"), "verified\n");
  git(directory, "add", ".");
  git(directory, "commit", "-m", "verified");
  const revision = git(directory, "rev-parse", "HEAD");
  writeFileSync(path.join(directory, "tracked"), "unpublished\n");
  git(directory, "commit", "-am", "unpublished");
  const head = git(directory, "rev-parse", "HEAD");
  writeFileSync(path.join(directory, "tracked"), "staged\n");
  git(directory, "add", "tracked");
  writeFileSync(path.join(directory, "tracked"), "unstaged\n");
  writeFileSync(path.join(directory, "untracked"), "untracked\n");

  return { directory, revision, head };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("preserves unpublished commits and all edit classes across two restorations", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-recovery-"));
  roots.push(root);
  const repos = [repo(root, "skills"), repo(root, "opencode")];
  const rescues = restoreRepositories(repos);

  for (const [index, item] of repos.entries()) {
    const rescue = rescues[index]!;
    expect(git(item.directory, "rev-parse", "HEAD")).toBe(item.revision);
    expect(git(item.directory, "rev-parse", rescue.branch)).toBe(item.head);
    expect(readFileSync(path.join(item.directory, "tracked"), "utf8")).toBe("verified\n");
    git(item.directory, "checkout", rescue.branch);
    git(item.directory, "stash", "apply", "--index", rescue.stash!);
    expect(git(item.directory, "show", ":tracked")).toBe("staged");
    expect(readFileSync(path.join(item.directory, "tracked"), "utf8")).toBe("unstaged\n");
    expect(readFileSync(path.join(item.directory, "untracked"), "utf8")).toBe("untracked\n");
  }
});

test("preflights both targets before changing either", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-recovery-"));
  roots.push(root);
  const first = repo(root, "skills");
  const second = repo(root, "opencode");
  expect(() => restoreRepositories([first, { ...second, revision: "0".repeat(40) }])).toThrow();
  expect(git(first.directory, "rev-parse", "HEAD")).toBe(first.head);
  expect(readFileSync(path.join(first.directory, "tracked"), "utf8")).toBe("unstaged\n");
  expect(git(first.directory, "branch", "--list", "recovery-rescue-*")).toBe("");
});

test("a checkout refusal retains the rescue branch and edit stash", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-recovery-"));
  roots.push(root);
  const item = repo(root, "skills");
  // A tracked file in the target collides with an ignored, currently untracked file.
  git(item.directory, "stash", "push", "--include-untracked");
  git(item.directory, "checkout", "--detach", item.revision);
  writeFileSync(path.join(item.directory, "collision"), "target\n");
  git(item.directory, "add", "collision");
  git(item.directory, "commit", "-m", "target with collision");
  const target = git(item.directory, "rev-parse", "HEAD");
  git(item.directory, "checkout", "main");
  git(item.directory, "stash", "pop", "--index");
  git(item.directory, "config", "core.excludesfile", path.join(root, "ignore"));
  writeFileSync(path.join(root, "ignore"), "collision\n");
  writeFileSync(path.join(item.directory, "collision"), "keep\n");
  expect(() => restoreRepositories([{ directory: item.directory, revision: target }])).toThrow();
  expect(readFileSync(path.join(item.directory, "collision"), "utf8")).toBe("keep\n");
  expect(git(item.directory, "branch", "--list", "recovery-rescue-*")).toContain(
    "recovery-rescue-",
  );
  expect(
    git(item.directory, "for-each-ref", "--format=%(refname)", "refs/brain-recovery/"),
  ).toContain("refs/brain-recovery/");
});
