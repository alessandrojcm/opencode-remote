import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const runGit = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

let h: Harness;

beforeAll(async () => {
  h = await startHarness(({ root }) => {
    const bare = path.join(root, "config-remote.git");
    const author = path.join(root, "author");
    const skills = path.join(root, "home", ".agents");
    mkdirSync(path.dirname(skills), { recursive: true });
    runGit(root, "init", "--bare", "--initial-branch=main", bare);
    runGit(root, "clone", bare, author);
    runGit(author, "config", "user.email", "test@example.invalid");
    runGit(author, "config", "user.name", "Test");
    writeFileSync(path.join(author, "revision"), "first");
    runGit(author, "add", "revision");
    runGit(author, "commit", "-m", "first");
    runGit(author, "push", "-u", "origin", "main");
    runGit(root, "clone", bare, skills);
    writeFileSync(path.join(skills, "local"), "untracked");
    writeFileSync(path.join(author, "revision"), "second");
    runGit(author, "commit", "-am", "second");
    runGit(author, "push");
  });
}, 60000);

afterAll(() => h?.stop());

const call = (method: string, input: Schema.Json = {}, directory = h.brainDirectory) =>
  h.request("POST", `/api/rpc/brain.config/${method}`, { directory, body: { input } });

const Status = Schema.Struct({
  output: Schema.Struct({
    repos: Schema.Array(
      Schema.Struct({ kind: Schema.String, attached: Schema.Boolean, dirty: Schema.Boolean }),
    ),
    errors: Schema.Array(Schema.Struct({ kind: Schema.String, message: Schema.String })),
  }),
});

describe("brain.config product plugin", () => {
  test("startup sync pulls before serving and preserves untracked files", async () => {
    expect(readFileSync(path.join(h.root, "home", ".agents", "revision"), "utf8")).toBe("second");
    expect(readFileSync(path.join(h.root, "home", ".agents", "local"), "utf8")).toBe("untracked");
    const response = await call("status");
    expect(response.status).toBe(200);
    const { output } = Schema.decodeUnknownSync(Status)(response.body);
    expect(output.repos).toContainEqual({ kind: "skills", attached: true, dirty: true });
    expect(output.repos.some((repo) => repo.kind === "opencode" && !repo.attached)).toBe(true);
    expect(output.errors).toEqual([]);
  });
  test("exposes only safe control methods at the Brain location", async () => {
    const invalid = await call("attach", {
      kind: "skills",
      url: "https://secret@github.com/o/repo",
    });

    expect(invalid.status).toBe(200);
    expect(invalid.text).not.toContain("secret@");
    expect(invalid.text).toContain("credential-free");
    const wrongLocation = await call("status", {}, h.projects.a);
    expect(wrongLocation.status).not.toBe(200);
    const customizations = await call("customizations");
    expect(customizations.status).toBe(200);
    expect(customizations.text).toContain("brain.config");
    expect((await call("blueprints")).status).toBe(200);
    const recovery = await call("recoveryStatus");
    expect(recovery.status).toBe(200);
    expect(recovery.text).toContain('"verified":false');
    expect(
      (
        await call("confirmRecovery", {
          bootId: "00000000-0000-4000-8000-000000000000",
          revisions: { skills: null, opencode: null },
          acknowledged: true,
        })
      ).text,
    ).toContain('"ok":false');
    expect(
      (
        await call("confirmRecovery", {
          bootId: "00000000-0000-4000-8000-000000000000",
          revisions: { skills: null, opencode: null },
          acknowledged: false,
        })
      ).status,
    ).not.toBe(200);
  });
  test("startup sync failure is reported without blocking the Brain or revealing remote details", async () => {
    const skills = path.join(h.root, "home", ".agents");
    runGit(skills, "remote", "set-url", "origin", path.join(h.root, "missing-private-remote"));
    await h.restart();
    const response = await call("status");
    expect(response.status).toBe(200);
    const { output } = Schema.decodeUnknownSync(Status)(response.body);
    expect(
      output.errors.some(
        (entry) => entry.kind === "skills" && entry.message.includes("sync failed"),
      ),
    ).toBe(true);
    expect(response.text).not.toContain("missing-private-remote");
    expect(h.output()).not.toContain("missing-private-remote");
  }, 60000);
});
