import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { expect, test } from "vite-plus/test";
import { ConfigRepoLock } from "../src/config-repos/config-repos.ts";
import { FnoxAge } from "../src/config-repos/fnox-age.ts";
import { Secrets } from "../src/config-repos/secrets.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

test.each(["main", "recovery-active-test"] as const)(
  "real fnox pushes only the tracked upstream from %s",
  async (branch) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "brain-secrets-"));
    const bare = path.join(root, "remote.git");
    const repo = path.join(root, "repo");
    const binary = execFileSync("which", ["fnox"], { encoding: "utf8" }).trim();
    const key1 = path.join(root, "brain");
    const key2 = path.join(root, "user");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key1]);
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key2]);
    const recipients = [key1, key2].map((key) => readFileSync(`${key}.pub`, "utf8").trim());
    git(root, "init", "--bare", "--initial-branch=main", bare);
    git(root, "clone", bare, repo);
    git(repo, "config", "user.email", "test@example.invalid");
    git(repo, "config", "user.name", "Test");
    writeFileSync(
      path.join(repo, "fnox.toml"),
      `default_provider = "age"\n[providers.age]\ntype = "age"\nkey_file = ${JSON.stringify(key1)}\nrecipients = ${JSON.stringify(recipients)}\n`,
    );
    git(repo, "add", "fnox.toml");
    git(repo, "commit", "-m", "base");
    git(repo, "push", "-u", "origin", "main");
    git(repo, "branch", "unrelated");
    git(repo, "push", "origin", "refs/heads/unrelated:refs/heads/unrelated");
    const unrelated = git(bare, "rev-parse", "refs/heads/unrelated");
    git(repo, "switch", "unrelated");
    writeFileSync(path.join(repo, "unrelated-local"), "must not be pushed");
    git(repo, "add", "unrelated-local");
    git(repo, "commit", "-m", "local unrelated change");
    git(repo, "switch", "main");

    if (branch !== "main") git(repo, "switch", "-c", branch, "--track", "origin/main");
    git(repo, "config", "remote.origin.push", "refs/heads/unrelated:refs/heads/unrelated");

    const tokenFile = path.join(root, "sandbox-token");
    writeFileSync(tokenFile, "old-token", { mode: 0o644 });

    const layer = Secrets.layer(repo, tokenFile).pipe(
      Layer.provide(FnoxAge.layer(binary)),
      Layer.provide(ConfigRepoLock.layer),
      Layer.provide(NodeServices.layer),
    );

    const runtime = ManagedRuntime.make(layer);
    const secret = "local-test-secret-value";

    try {
      await runtime.runPromise(
        Effect.flatMap(Secrets, (service) => service.set("API_KEY", Redacted.make(secret))),
      );
      expect(await runtime.runPromise(Effect.flatMap(Secrets, (service) => service.names))).toEqual(
        ["API_KEY"],
      );
      expect(readFileSync(path.join(repo, "fnox.toml"), "utf8")).not.toContain(secret);
      expect(readFileSync(path.join(repo, "fnox.toml"), "utf8")).toContain("default_provider");
      expect(git(repo, "rev-parse", "HEAD")).toBe(git(bare, "rev-parse", "refs/heads/main"));
      expect(git(bare, "rev-parse", "refs/heads/unrelated")).toBe(unrelated);

      const cloned = path.join(root, "recloned");
      git(root, "clone", bare, cloned);
      const clonedConfig = path.join(cloned, "fnox.toml");
      // An explicit fnox provider key_file overrides FNOX_AGE_KEY_FILE. Select the
      // User's local identity without changing any cloned ciphertext or recipients.
      writeFileSync(
        clonedConfig,
        readFileSync(clonedConfig, "utf8").replace(
          `key_file = ${JSON.stringify(key1)}`,
          `key_file = ${JSON.stringify(key2)}`,
        ),
      );
      renameSync(key1, `${key1}.saved`);

      try {
        const decrypted = execFileSync(
          binary,
          ["--no-daemon", "--non-interactive", "-c", clonedConfig, "get", "API_KEY"],
          {
            encoding: "utf8",
            env: { ...process.env, HOME: cloned, FNOX_CONFIG_DIR: cloned, FNOX_AGE_KEY_FILE: key2 },
          },
        );

        expect(decrypted).toBe(`${secret}\n`);
      } finally {
        renameSync(`${key1}.saved`, key1);
      }

      writeFileSync(path.join(repo, "untracked"), "preserve");
      await expect(
        runtime.runPromise(Effect.flatMap(Secrets, (service) => service.remove("API_KEY"))),
      ).rejects.toThrow("local changes");
      expect(readFileSync(path.join(repo, "untracked"), "utf8")).toBe("preserve");
      rmSync(path.join(repo, "untracked"));
      await runtime.runPromise(Effect.flatMap(Secrets, (service) => service.remove("API_KEY")));
      expect(await runtime.runPromise(Effect.flatMap(Secrets, (service) => service.names))).toEqual(
        [],
      );
      const expiresAt = "2030-01-01T00:00:00.000Z";
      await runtime.runPromise(
        Effect.flatMap(Secrets, (service) =>
          service.replaceToken(Redacted.make(secret), expiresAt),
        ),
      );
      expect(
        await runtime.runPromise(Effect.flatMap(Secrets, (service) => service.tokenStatus)),
      ).toEqual({ configured: true, expiresAt, handoff: "restart-required" });
      expect(readFileSync(path.join(repo, "fnox.toml"), "utf8")).not.toContain(secret);
      expect(readFileSync(tokenFile, "utf8")).toBe(secret);
      expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
      writeFileSync(tokenFile, "old-token");
      await runtime.runPromise(Effect.flatMap(Secrets, (service) => service.applyToken));
      expect(readFileSync(tokenFile, "utf8")).toBe(secret);
      const file = path.join(repo, "fnox.toml");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(key1, path.join(root, "missing-identity")),
      );

      const failure = await runtime.runPromise(
        Effect.flatMap(Secrets, (service) => service.applyToken).pipe(Effect.flip),
      );

      expect(failure.reason).not.toContain(secret);
      expect(readFileSync(tokenFile, "utf8")).toBe(secret);
      await expect(
        runtime.runPromise(
          Effect.flatMap(Secrets, (service) => service.set("SPRITE_TOKEN", Redacted.make(secret))),
        ),
      ).rejects.toThrow("token replacement");
      await expect(
        runtime.runPromise(
          Effect.flatMap(Secrets, (service) =>
            service.replaceToken(Redacted.make(secret), "not-a-date"),
          ),
        ),
      ).rejects.toThrow("Token expiry");
    } finally {
      await runtime.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("refuses a missing upstream and preserves an encrypted commit after non-fast-forward", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-secrets-upstream-"));
  const bare = path.join(root, "remote.git");
  const repo = path.join(root, "repo");
  const other = path.join(root, "other");
  git(root, "init", "--bare", "--initial-branch=main", bare);
  git(root, "clone", bare, repo);
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "Test");
  writeFileSync(
    path.join(repo, "fnox.toml"),
    '[providers.age]\ntype = "age"\nrecipients = ["age1first", "age1second"]\n',
  );
  git(repo, "add", "fnox.toml");
  git(repo, "commit", "-m", "base");
  git(repo, "push", "-u", "origin", "main");
  git(root, "clone", bare, other);
  git(other, "config", "user.email", "test@example.invalid");
  git(other, "config", "user.name", "Test");
  const ciphertext = Buffer.from("age-encryption.org/v1\nfixture-ciphertext").toString("base64");

  const layer = Secrets.layer(repo).pipe(
    Layer.provide(FnoxAge.layerTest(() => Effect.succeed(ciphertext))),
    Layer.provide(ConfigRepoLock.layer),
    Layer.provide(NodeServices.layer),
  );

  const runtime = ManagedRuntime.make(layer);
  const secret = "local-failure-secret";

  try {
    git(repo, "branch", "--unset-upstream");
    const before = git(repo, "rev-parse", "HEAD");
    await expect(
      runtime.runPromise(
        Effect.flatMap(Secrets, (service) => service.set("API_KEY", Redacted.make(secret))),
      ),
    ).rejects.toThrow("upstream");
    expect(git(repo, "rev-parse", "HEAD")).toBe(before);
    git(repo, "branch", "--set-upstream-to", "origin/main");
    writeFileSync(path.join(other, "remote-change"), "remote change");
    git(other, "add", "remote-change");
    git(other, "commit", "-m", "remote change");
    git(other, "push", "origin", "main");
    const remote = git(bare, "rev-parse", "refs/heads/main");

    const result = await runtime.runPromise(
      Effect.flatMap(Secrets, (service) => service.set("API_KEY", Redacted.make(secret))).pipe(
        Effect.flip,
      ),
    );

    expect(result.reason).toContain("commit was saved locally but push failed");
    expect(result.reason).not.toContain(secret);
    expect(git(repo, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(bare, "rev-parse", "refs/heads/main")).toBe(remote);
    expect(readFileSync(path.join(repo, "fnox.toml"), "utf8")).not.toContain(secret);
  } finally {
    await runtime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("never applies the Config repo's token when rotation owns the token file", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "brain-secrets-rotation-"));
  const tokenFile = path.join(root, "sandbox-token");
  writeFileSync(tokenFile, "rotated-token", { mode: 0o600 });

  const runtime = ManagedRuntime.make(
    Secrets.layer(root, tokenFile, "rotation").pipe(
      Layer.provide(FnoxAge.layer("fnox")),
      Layer.provide(ConfigRepoLock.layer),
      Layer.provide(NodeServices.layer),
    ),
  );

  try {
    const result = await runtime.runPromise(
      Effect.gen(function* () {
        const secrets = yield* Secrets;

        return {
          status: yield* secrets.tokenStatus,
          apply: yield* secrets.applyToken.pipe(Effect.flip),
          replace: yield* secrets
            .replaceToken(Redacted.make("older-token"), "2030-01-01T00:00:00.000Z")
            .pipe(Effect.flip),
        };
      }),
    );

    expect(result.status).toEqual({ configured: true });
    expect(result.apply.reason).toContain("rotate brain");
    expect(result.replace.reason).toContain("rotate brain");
    expect(readFileSync(tokenFile, "utf8")).toBe("rotated-token");
  } finally {
    await runtime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
