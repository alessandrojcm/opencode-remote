import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

let h: Harness;

beforeAll(async () => {
  const env: Record<string, string> = {};

  h = await startHarness(
    ({ root }) => {
      const bare = path.join(root, "secret-remote.git");
      const repo = path.join(root, "config", "opencode");
      mkdirSync(path.dirname(repo), { recursive: true });
      const keys = ["brain-key", "user-key"].map((name) => path.join(root, name));

      for (const key of keys)
        execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
      const recipients = keys.map((key) => readFileSync(`${key}.pub`, "utf8").trim());
      env.BRAIN_SANDBOX_TOKEN_FILE = path.join(root, "sandbox-token");
      writeFileSync(env.BRAIN_SANDBOX_TOKEN_FILE, "previous-local-token", { mode: 0o600 });
      git(root, "init", "--bare", "--initial-branch=main", bare);
      git(root, "clone", bare, repo);
      git(repo, "config", "user.email", "test@example.invalid");
      git(repo, "config", "user.name", "Test");
      writeFileSync(
        path.join(repo, "fnox.toml"),
        `[providers.age]\ntype = "age"\nkey_file = ${JSON.stringify(keys[0])}\nrecipients = ${JSON.stringify(recipients)}\n`,
      );
      git(repo, "add", "fnox.toml");
      git(repo, "commit", "-m", "base");
      git(repo, "push", "-u", "origin", "main");
    },
    { env },
  );
}, 60000);

afterAll(() => h?.stop());

test("emitted brain.secrets RPC stores ciphertext and exposes only names and token metadata", async () => {
  const secret = "integration-only-sensitive-value";

  const post = (method: string, input: { readonly [key: string]: string }) =>
    h.request("POST", `/api/rpc/brain.secrets/${method}`, {
      directory: h.brainDirectory,
      body: { input },
    });

  const set = await post("set", { name: "API_KEY", value: secret });
  expect(set.status).toBe(200);
  expect(set.body).toEqual({ output: { ok: true } });
  expect(set.text).not.toContain(secret);
  expect(readFileSync(path.join(h.root, "config", "opencode", "fnox.toml"), "utf8")).not.toContain(
    secret,
  );
  const list = await post("list", {});
  expect(list.text).toContain("API_KEY");
  expect(list.text).not.toContain(secret);
  const expiry = "2030-01-01T00:00:00.000Z";
  const replace = await post("replaceToken", { value: secret, expiresAt: expiry });
  expect(replace.status).toBe(200);
  expect(replace.body).toEqual({ output: { ok: true } });
  expect(replace.text).not.toContain(secret);
  const tokenFile = path.join(h.root, "sandbox-token");
  expect(readFileSync(tokenFile, "utf8")).toBe(secret);
  expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  const status = await post("tokenStatus", {});
  expect(status.text).toContain(expiry);
  expect(status.text).toContain("restart-required");
  expect(status.text).not.toContain(secret);
  await h.restart();
  expect(readFileSync(tokenFile, "utf8")).toBe(secret);
  expect(h.output()).not.toContain(secret);
}, 60000);
