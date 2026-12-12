import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

let h: Harness;

beforeAll(async () => {
  const env: Record<string, string> = {};

  h = await startHarness(
    ({ root, a, b }) => {
      const bare = path.join(root, "secret-remote.git");
      const repo = path.join(root, "config", "opencode");
      mkdirSync(path.dirname(repo), { recursive: true });
      const keys = ["brain-key", "user-key"].map((name) => path.join(root, name));

      for (const key of keys)
        execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
      const recipients = keys.map((key) => readFileSync(`${key}.pub`, "utf8").trim());
      env.BRAIN_SANDBOX_TOKEN_FILE = path.join(root, "sandbox-token");
      // The token file without Sprites provisioning: nothing here reaches the Sprites API.
      env.BRAIN_SANDBOX_PROVISIONER = "none";
      writeFileSync(env.BRAIN_SANDBOX_TOKEN_FILE, "previous-local-token", { mode: 0o600 });
      git(root, "init", "--bare", "--initial-branch=main", bare);
      git(root, "clone", bare, repo);
      git(repo, "config", "user.email", "test@example.invalid");
      git(repo, "config", "user.name", "Test");
      writeFileSync(
        path.join(repo, "fnox.toml"),
        `[providers.age]\ntype = "age"\nkey_file = ${JSON.stringify(keys[0])}\nrecipients = ${JSON.stringify(recipients)}\n`,
      );
      execFileSync(
        "fnox",
        [
          "--no-daemon",
          "--non-interactive",
          "-c",
          path.join(repo, "fnox.toml"),
          "set",
          "-p",
          "age",
          "LEGACY_GLOBAL",
        ],
        {
          input: "legacy-test-value",
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      git(repo, "add", "fnox.toml");
      git(repo, "commit", "-m", "base");
      git(repo, "push", "-u", "origin", "main");

      for (const [index, project] of [a, b].entries()) {
        const remote = path.join(root, `project-${index}.git`);
        git(root, "init", "--bare", "--initial-branch=main", remote);
        git(project, "remote", "set-url", "origin", remote);
        writeFileSync(
          path.join(project, "fnox.toml"),
          `[providers.age]\ntype = "age"\nrecipients = ${JSON.stringify(recipients)}\n`,
        );
        git(project, "add", "fnox.toml");
        git(project, "commit", "-m", "Configure age");
        git(project, "push", "-u", "origin", "main");
      }
    },
    { env },
  );
}, 60000);

afterAll(() => h?.stop());

test("emitted brain.secrets RPC isolates Project storage and leaves the Brain token to rotation", async () => {
  const secret = "integration-only-sensitive-value";

  const post = (method: string, input: { readonly [key: string]: string }) =>
    h.request("POST", `/api/rpc/brain.secrets/${method}`, {
      directory: h.brainDirectory,
      body: { input },
    });

  const config = path.join(h.root, "config", "opencode", "fnox.toml");
  const before = readFileSync(config, "utf8");
  expect(before).toContain("LEGACY_GLOBAL");
  expect(before).not.toContain("legacy-test-value");
  const set = await post("set", { directory: h.projects.a, name: "API_KEY", value: secret });
  expect(set.status).toBe(200);
  expect(set.body).toEqual({ output: { ok: true } });
  const other = "other-project-sensitive-value";
  expect(
    (await post("set", { directory: h.projects.b, name: "API_KEY", value: other })).body,
  ).toEqual({ output: { ok: true } });

  for (const project of [h.projects.a, h.projects.b]) {
    const encrypted = readFileSync(path.join(project, "fnox.toml"), "utf8");
    expect(encrypted).not.toContain(secret);
    expect(encrypted).not.toContain(other);
    expect(git(project, "rev-parse", "HEAD")).toBe(git(project, "rev-parse", "@{upstream}"));
  }

  for (const [index, expected] of [secret, other].entries()) {
    const clone = path.join(h.root, `verify-${index}`);
    git(h.root, "clone", path.join(h.root, `project-${index}.git`), clone);

    const decrypted = execFileSync(
      "fnox",
      ["--no-daemon", "--non-interactive", "-c", path.join(clone, "fnox.toml"), "get", "API_KEY"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: clone,
          FNOX_CONFIG_DIR: clone,
          FNOX_AGE_KEY_FILE: path.join(h.root, "user-key"),
        },
      },
    );

    expect(decrypted).toBe(`${expected}\n`);
  }

  expect(readFileSync(path.join(h.projects.a, "fnox.toml"), "utf8")).not.toBe(
    readFileSync(path.join(h.projects.b, "fnox.toml"), "utf8"),
  );
  expect(set.text).not.toContain(secret);
  expect(readFileSync(path.join(h.root, "config", "opencode", "fnox.toml"), "utf8")).not.toContain(
    secret,
  );
  const list = await post("list", { directory: h.projects.a });
  expect(list.text).toContain("API_KEY");
  expect(list.text).not.toContain("LEGACY_GLOBAL");
  expect(readFileSync(path.join(h.projects.a, "fnox.toml"), "utf8")).not.toContain("LEGACY_GLOBAL");
  expect(readFileSync(path.join(h.projects.b, "fnox.toml"), "utf8")).not.toContain("LEGACY_GLOBAL");
  expect(list.text).not.toContain(secret);
  expect(readFileSync(config, "utf8")).toBe(before);
  expect(
    (await post("set", { directory: h.projects.a, name: "SPRITE_TOKEN", value: secret })).body,
  ).toMatchObject({ output: { ok: false } });
  expect(readFileSync(path.join(h.root, "sandbox-token"), "utf8")).toBe("previous-local-token");
  expect((await post("set", { name: "API_KEY", value: secret })).status).not.toBe(200);

  for (const directory of [
    h.brainDirectory,
    "/projects/one",
    "../relative",
    `${h.projects.a}/..`,
    `${h.projects.a}/subdirectory`,
  ]) {
    expect((await post("set", { directory, name: "API_KEY", value: secret })).body).toMatchObject({
      output: { ok: false },
    });
  }

  const link = path.join(h.root, "project-link");
  symlinkSync(h.projects.a, link);
  expect((await post("list", { directory: link })).body).toMatchObject({
    output: { names: [], error: expect.any(String) },
  });
  expect((await post("remove", { directory: h.projects.a, name: "API_KEY" })).body).toEqual({
    output: { ok: true },
  });
  expect((await post("list", { directory: h.projects.a })).text).not.toContain("API_KEY");
  expect((await post("list", { directory: h.projects.b })).text).toContain("API_KEY");
  const configB = path.join(h.projects.b, "fnox.toml");
  renameSync(configB, `${configB}.saved`);
  symlinkSync(path.join(h.projects.a, "fnox.toml"), configB);
  expect((await post("list", { directory: h.projects.b })).body).toMatchObject({
    output: { error: expect.any(String) },
  });
  rmSync(configB);
  renameSync(`${configB}.saved`, configB);
  const gitB = path.join(h.projects.b, ".git");
  renameSync(gitB, `${gitB}.saved`);
  symlinkSync(path.join(h.projects.a, ".git"), gitB);
  expect((await post("list", { directory: h.projects.b })).body).toMatchObject({
    output: { error: expect.any(String) },
  });
  rmSync(gitB);
  renameSync(`${gitB}.saved`, gitB);
  writeFileSync(path.join(h.projects.b, "dirty"), "preserve me");
  expect((await post("remove", { directory: h.projects.b, name: "API_KEY" })).body).toMatchObject({
    output: { ok: false },
  });
  expect(readFileSync(path.join(h.projects.b, "dirty"), "utf8")).toBe("preserve me");
  rmSync(path.join(h.projects.b, "dirty"));
  const remoteB = path.join(h.root, "project-1.git");
  git(h.projects.b, "remote", "set-url", "origin", path.join(h.root, "missing.git"));
  const failedPush = await post("set", { directory: h.projects.b, name: "API_KEY", value: other });
  expect(failedPush.body).toMatchObject({
    output: { ok: false, error: expect.stringContaining("push failed") },
  });
  expect(readFileSync(configB, "utf8")).not.toContain(other);
  git(h.projects.b, "remote", "set-url", "origin", remoteB);
  git(h.projects.b, "push", "origin", "main");
  const calls = JSON.stringify(h.fake.calls());
  expect(calls).toContain("sbx-a");
  expect(calls).toContain("sbx-b");
  expect(calls).not.toContain(secret);
  expect(calls).not.toContain(other);
  const expiry = "2030-01-01T00:00:00.000Z";
  // Rotation owns the Brain's token file: replacement is refused and the file is untouched.
  const replace = await post("replaceToken", { value: secret, expiresAt: expiry });
  expect(replace.status).toBe(200);
  expect(replace.body).toMatchObject({
    output: { ok: false, error: expect.stringContaining("deployment stack") },
  });
  expect(replace.text).not.toContain(secret);
  const tokenFile = path.join(h.root, "sandbox-token");
  expect(readFileSync(tokenFile, "utf8")).toBe("previous-local-token");
  const status = await post("tokenStatus", {});
  expect(status.body).toMatchObject({ output: { configured: true } });
  await h.restart();
  expect(readFileSync(tokenFile, "utf8")).toBe("previous-local-token");
  expect(h.output()).not.toContain(secret);
}, 60000);
