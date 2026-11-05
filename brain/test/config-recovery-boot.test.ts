import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Schema } from "effect";
import { expect, test } from "vite-plus/test";
import { recover } from "../bin/brain-recover.mjs";
import { startHarness } from "./harness.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

test("emitted Brain keeps recovered revision through boots until explicit User sync", async () => {
  let revision = "";
  let skills = "";

  const h = await startHarness(({ root }) => {
    const bare = path.join(root, "remote.git");
    const author = path.join(root, "author");
    skills = path.join(root, "home", ".agents");
    const opencode = path.join(root, "config", "opencode");
    const state = path.join(root, "srv", "brain", "config-state");
    mkdirSync(path.dirname(skills), { recursive: true });
    mkdirSync(path.dirname(opencode), { recursive: true });
    mkdirSync(state, { recursive: true });
    git(root, "init", "--bare", "--initial-branch=main", bare);
    git(root, "clone", bare, author);
    git(author, "config", "user.name", "Test");
    git(author, "config", "user.email", "test@example.invalid");
    writeFileSync(path.join(author, "config"), "verified\n");
    git(author, "add", ".");
    git(author, "commit", "-m", "verified");
    revision = git(author, "rev-parse", "HEAD");
    git(author, "push", "-u", "origin", "main");
    writeFileSync(path.join(author, "config"), "broken\n");
    git(author, "commit", "-am", "broken");
    git(author, "push");
    git(root, "clone", bare, skills);
    writeFileSync(
      path.join(state, "verified-checkpoint-v2.json"),
      JSON.stringify({
        version: 2,
        verified: true,
        bootId: "00000000-0000-4000-8000-000000000000",
        revisions: { skills: revision, opencode: null },
        roots: { skills, opencode },
      }),
    );
    recover(state, { stop: () => {}, restart: () => {} });
  });

  try {
    const status = async () =>
      h.request("POST", "/api/rpc/brain.config/status", {
        directory: h.brainDirectory,
        body: { input: {} },
      });

    expect(readFileSync(path.join(skills, "config"), "utf8")).toBe("verified\n");
    expect(git(skills, "rev-parse", "HEAD")).toBe(revision);
    expect(git(skills, "branch", "--show-current")).toMatch(/^recovery-active-/);
    expect((await status()).text).toContain('"recoveryPinned":true');
    expect((await status()).text).toContain("startup sync is paused");
    await h.restart();
    expect(readFileSync(path.join(skills, "config"), "utf8")).toBe("verified\n");
    git(skills, "remote", "set-url", "origin", path.join(h.root, "unavailable.git"));

    const failed = await h.request("POST", "/api/rpc/brain.config/sync", {
      directory: h.brainDirectory,
      body: { input: { kind: "skills" } },
    });

    expect(failed.text).toContain('"ok":false');
    expect((await status()).text).toContain('"recoveryPinned":true');
    git(skills, "remote", "set-url", "origin", path.join(h.root, "remote.git"));

    const sync = await h.request("POST", "/api/rpc/brain.config/sync", {
      directory: h.brainDirectory,
      body: { input: { kind: "skills" } },
    });

    expect(sync.text).toContain('"ok":true');
    expect(readFileSync(path.join(skills, "config"), "utf8")).toBe("broken\n");

    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({
        output: Schema.Struct({
          repos: Schema.Array(
            Schema.Struct({ kind: Schema.String, recoveryPinned: Schema.optional(Schema.Boolean) }),
          ),
        }),
      }),
    )((await status()).body);

    expect(
      decoded.output.repos.find((repo) => repo.kind === "skills")?.recoveryPinned,
    ).toBeUndefined();
  } finally {
    await h.stop();
  }
}, 60000);

test("a Brain started during out-of-band recovery waits for its lock before startup sync", async () => {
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
      lock = path.join(root, "srv", "brain", "config-state", "recovery.lock");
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
      // Recovery still holds the lock: once the Brain reports that it waits, nothing has pulled.
      onOutput: (output) => {
        if (during || !output.includes("Config recovery in progress")) return;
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
