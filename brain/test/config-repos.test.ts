import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, ManagedRuntime, Ref } from "effect";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  ConfigRepoLock,
  ConfigRepos,
  type ConfigRepoPaths,
} from "../src/config-repos/config-repos.ts";

const roots: string[] = [];
const previousGitConfig = process.env.GIT_CONFIG_GLOBAL;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

const setup = (backend: "production" | "test") => {
  const root = mkdtempSync(path.join(os.tmpdir(), "config-repos-"));
  roots.push(root);
  const bare = path.join(root, "remote.git");
  const author = path.join(root, "author");
  git(root, "init", "--bare", "--initial-branch=main", bare);
  git(root, "clone", bare, author);
  git(author, "config", "user.email", "test@example.invalid");
  git(author, "config", "user.name", "Test");
  writeFileSync(path.join(author, "tracked"), "base\n");
  git(author, "add", ".");
  git(author, "commit", "-m", "base");
  git(author, "push", "-u", "origin", "main");
  const url = "https://github.com/fixture/config.git";
  const config = path.join(root, "gitconfig");
  writeFileSync(config, `[url "file://${bare}"]\n  insteadOf = ${url}\n`);
  process.env.GIT_CONFIG_GLOBAL = config;

  const paths: ConfigRepoPaths = {
    skills: path.join(root, "skills"),
    opencode: path.join(root, "opencode"),
    state: path.join(root, "state"),
  };

  const deps = NodeServices.layer;

  const runtime = ManagedRuntime.make(
    (backend === "production" ? ConfigRepos.layer(paths) : ConfigRepos.layerTest(paths)).pipe(
      Layer.provide(ConfigRepoLock.layer),
      Layer.provide(deps),
    ),
  );

  const run = <A, E>(program: Effect.Effect<A, E, ConfigRepos>) => runtime.runPromise(program);

  return { bare, url, author, paths, run, runtime };
};

afterEach(() => {
  if (previousGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = previousGitConfig;

  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const lockingContract = Effect.gen(function* () {
  const lock = yield* ConfigRepoLock;
  const active = yield* Ref.make(0);
  const maximum = yield* Ref.make(0);

  const operation = lock.withLock(
    Effect.gen(function* () {
      const count = yield* Ref.updateAndGet(active, (value) => value + 1);
      yield* Ref.update(maximum, (value) => Math.max(value, count));
      yield* Effect.sleep("10 millis");
      yield* Ref.update(active, (value) => value - 1);
    }),
  );

  yield* Effect.all([operation, operation], { concurrency: 2 });

  return yield* Ref.get(maximum);
}).pipe(Effect.provide(ConfigRepoLock.layer));

describe.each(["production", "test"] as const)("Config repo lifecycle: %s", (backend) => {
  test("one lock serializes independent Config repo and Secret callers", async () => {
    const result = await Effect.runPromise(lockingContract);
    expect(result).toBe(1);
  });
  test("attaches optional repos, refuses replacement and discovers names", async () => {
    const f = setup(backend);

    try {
      const before = await f.run(
        Effect.flatMap(ConfigRepos, (service) => service.status("skills")),
      );

      expect(before.attached).toBe(false);
      await f.run(Effect.flatMap(ConfigRepos, (service) => service.attach("opencode", f.url)));
      await expect(
        f.run(Effect.flatMap(ConfigRepos, (service) => service.attach("opencode", f.url))),
      ).rejects.toThrow("already exists");
      mkdirSync(path.join(f.paths.opencode, "blueprints"));
      writeFileSync(path.join(f.paths.opencode, "blueprints", "example"), "private content");
      expect(
        await f.run(Effect.flatMap(ConfigRepos, (service) => service.discoverBlueprints)),
      ).toEqual(["example"]);
      expect(existsSync(path.join(f.paths.state, "known-good.json"))).toBe(false);
    } finally {
      await f.runtime.dispose();
    }
  });
  test("rebases local commits and preserves dirty and untracked files", async () => {
    const f = setup(backend);

    try {
      await f.run(Effect.flatMap(ConfigRepos, (service) => service.attach("skills", f.url)));
      git(f.paths.skills, "config", "user.email", "test@example.invalid");
      git(f.paths.skills, "config", "user.name", "Test");
      writeFileSync(path.join(f.paths.skills, "local"), "local commit\n");
      git(f.paths.skills, "add", "local");
      git(f.paths.skills, "commit", "-m", "local");
      writeFileSync(path.join(f.paths.skills, "tracked"), "dirty\n");
      writeFileSync(path.join(f.paths.skills, "untracked"), "keep\n");
      writeFileSync(path.join(f.author, "remote"), "remote\n");
      git(f.author, "add", "remote");
      git(f.author, "commit", "-m", "remote");
      git(f.author, "push");
      const state = await f.run(Effect.flatMap(ConfigRepos, (service) => service.sync("skills")));
      expect(state.dirty).toBe(true);
      expect(readFileSync(path.join(f.paths.skills, "tracked"), "utf8")).toBe("dirty\n");
      expect(readFileSync(path.join(f.paths.skills, "untracked"), "utf8")).toBe("keep\n");
      expect(readFileSync(path.join(f.paths.skills, "remote"), "utf8")).toBe("remote\n");
      expect(git(f.paths.skills, "log", "-1", "--format=%s")).toBe("local");
    } finally {
      await f.runtime.dispose();
    }
  });
  test("stops on rebase conflict without discarding untracked work", async () => {
    const f = setup(backend);

    try {
      await f.run(Effect.flatMap(ConfigRepos, (service) => service.attach("skills", f.url)));
      git(f.paths.skills, "config", "user.email", "test@example.invalid");
      git(f.paths.skills, "config", "user.name", "Test");
      writeFileSync(path.join(f.paths.skills, "tracked"), "local\n");
      git(f.paths.skills, "add", "tracked");
      git(f.paths.skills, "commit", "-m", "local");
      writeFileSync(path.join(f.paths.skills, "untracked"), "keep\n");
      writeFileSync(path.join(f.author, "tracked"), "remote\n");
      git(f.author, "add", "tracked");
      git(f.author, "commit", "-m", "remote");
      git(f.author, "push");
      await expect(
        f.run(Effect.flatMap(ConfigRepos, (service) => service.sync("skills"))),
      ).rejects.toThrow("resolve the conflict");
      expect(
        (await f.run(Effect.flatMap(ConfigRepos, (service) => service.status("skills")))).conflict,
      ).toBe(true);
      expect(readFileSync(path.join(f.paths.skills, "untracked"), "utf8")).toBe("keep\n");
      await expect(
        f.run(Effect.flatMap(ConfigRepos, (service) => service.sync("skills"))),
      ).rejects.toThrow("unfinished rebase");
    } finally {
      await f.runtime.dispose();
    }
  });
  test("reports an autostash apply conflict even when pull exits successfully", async () => {
    const f = setup(backend);

    try {
      await f.run(Effect.flatMap(ConfigRepos, (service) => service.attach("skills", f.url)));
      writeFileSync(path.join(f.paths.skills, "tracked"), "dirty local\n");
      writeFileSync(path.join(f.author, "tracked"), "remote\n");
      git(f.author, "add", "tracked");
      git(f.author, "commit", "-m", "remote");
      git(f.author, "push");
      await expect(
        f.run(Effect.flatMap(ConfigRepos, (service) => service.sync("skills"))),
      ).rejects.toThrow("local edits conflict");
      expect(
        (await f.run(Effect.flatMap(ConfigRepos, (service) => service.status("skills")))).conflict,
      ).toBe(true);
      expect(git(f.paths.skills, "stash", "list")).toContain("autostash");
    } finally {
      await f.runtime.dispose();
    }
  });
  test("production rejects embedded credentials and non-GitHub remotes", async () => {
    const f = setup(backend);

    const runtime = ManagedRuntime.make(
      ConfigRepos.layer(f.paths).pipe(
        Layer.provide(ConfigRepoLock.layer),
        Layer.provide(NodeServices.layer),
      ),
    );

    try {
      for (const url of [
        f.bare,
        "https://token@github.com/org/repo",
        "https://evil.invalid/org/repo",
      ]) {
        await expect(
          runtime.runPromise(
            Effect.flatMap(ConfigRepos, (service) => service.attach("skills", url)),
          ),
        ).rejects.toThrow("credential-free");
      }
    } finally {
      await runtime.dispose();
      await f.runtime.dispose();
    }
  });
});
