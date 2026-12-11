import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vite-plus/test";
import { startHarness } from "./harness.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

test("a Brain started during an out-of-band Config repo sync waits for its lock before startup sync", async () => {
  let skills = "";
  let before = "";
  let during = "";
  let after = "";
  let lock = "";

  const h = await startHarness(
    ({ root }) => {
      const bare = path.join(root, "remote.git");
      const author = path.join(root, "author");
      skills = path.join(root, "home", ".agents");
      lock = path.join(root, "srv", "brain", "config-state", "sync.lock");
      mkdirSync(path.dirname(skills), { recursive: true });
      mkdirSync(lock, { recursive: true });
      git(root, "init", "--bare", "--initial-branch=main", bare);
      git(root, "clone", bare, author);
      git(author, "config", "user.name", "Test");
      git(author, "config", "user.email", "test@example.invalid");
      writeFileSync(path.join(author, "config"), "one\n");
      git(author, "add", ".");
      git(author, "commit", "-m", "one");
      git(author, "push", "-u", "origin", "main");
      git(root, "clone", bare, skills);
      before = git(skills, "rev-parse", "HEAD");
      writeFileSync(path.join(author, "config"), "two\n");
      git(author, "commit", "-am", "two");
      git(author, "push");
      after = git(author, "rev-parse", "HEAD");
    },
    {
      // The sync still holds the lock: once the Brain reports that it waits, nothing has pulled.
      onOutput: (output) => {
        if (during || !output.includes("Out-of-band Config repo sync in progress")) return;
        during = git(skills, "rev-parse", "HEAD");
        rmSync(lock, { recursive: true });
      },
    },
  );

  try {
    expect(during).toBe(before);
    expect(git(skills, "rev-parse", "HEAD")).toBe(after);
  } finally {
    await h.stop();
  }
}, 60000);
