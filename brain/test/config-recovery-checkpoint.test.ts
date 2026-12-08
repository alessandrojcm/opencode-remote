import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer, ManagedRuntime } from "effect";
import * as PlatformError from "effect/PlatformError";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  ConfigRepoLock,
  ConfigRepos,
  type ConfigRepoPaths,
} from "../src/config-repos/config-repos.ts";
import { ConfigRecovery } from "../src/config-recovery/checkpoint.ts";

const roots: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "recovery-checkpoint-"));
  roots.push(root);

  const paths: ConfigRepoPaths = {
    skills: path.join(root, "skills"),
    opencode: path.join(root, "opencode"),
    state: path.join(root, "state"),
  };

  mkdirSync(paths.skills);
  git(paths.skills, "init", "--initial-branch=main");
  git(paths.skills, "config", "user.name", "Test");
  git(paths.skills, "config", "user.email", "test@example.invalid");
  writeFileSync(path.join(paths.skills, "config"), "one\n");
  git(paths.skills, "add", ".");
  git(paths.skills, "commit", "-m", "initial");

  return paths;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

for (const [name, layer] of [
  ["production", ConfigRecovery.layer],
  ["test", ConfigRecovery.layerTest],
] as const) {
  describe(`${name} ConfigRecovery contract`, () => {
    const runtime = (
      paths: ConfigRepoPaths,
      files: Layer.Layer<Layer.Success<typeof NodeServices.layer>> = NodeServices.layer,
    ) =>
      ManagedRuntime.make(
        layer(paths).pipe(
          Layer.provideMerge(ConfigRepos.layerTest(paths)),
          Layer.provideMerge(ConfigRepoLock.layer),
          Layer.provide(files),
        ),
      );

    test("requires explicit exact boot confirmation and reloads only the verified checkpoint", async () => {
      const paths = fixture();
      mkdirSync(paths.state);
      writeFileSync(path.join(paths.state, "known-good.json"), "{}\n");
      const first = runtime(paths);

      try {
        const status = await first.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        expect(status.candidate.valid).toBe(true);
        expect(status.candidate.verified).toBe(false);
        expect(status.checkpoint).toBeNull();
        expect(existsSync(path.join(paths.state, "verified-checkpoint-v2.json"))).toBe(false);

        const confirm = (bootId: string, revisions = status.candidate.revisions) =>
          first.runPromise(
            Effect.flatMap(ConfigRecovery, (s) =>
              s.confirm({ bootId, revisions, acknowledged: true }),
            ),
          );

        await expect(confirm("wrong")).rejects.toThrow();
        await expect(
          confirm(status.candidate.bootId, {
            ...status.candidate.revisions,
            skills: "0".repeat(40),
          }),
        ).rejects.toThrow();
        await confirm(status.candidate.bootId);
        // One recovery target binds the verified revisions to this Service's own Config roots.
        expect(
          JSON.parse(readFileSync(path.join(paths.state, "verified-checkpoint-v2.json"), "utf8")),
        ).toEqual({
          version: 2,
          verified: true,
          bootId: status.candidate.bootId,
          revisions: status.candidate.revisions,
          roots: { skills: paths.skills, opencode: paths.opencode },
        });
        expect(existsSync(path.join(paths.state, "verified-checkpoint-v1.json"))).toBe(false);
        expect(
          (await first.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status))).checkpoint
            ?.verified,
        ).toBe(true);
      } finally {
        await first.dispose();
      }

      const second = runtime(paths);

      try {
        const status = await second.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        expect(status.checkpoint?.verified).toBe(true);
        expect(status.checkpoint?.bootId).not.toBe(status.candidate.bootId);
      } finally {
        await second.dispose();
      }
    });
    test("rejects dirty and observed edits even when restored", async () => {
      const paths = fixture();
      const service = runtime(paths);

      try {
        const status = await service.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        writeFileSync(path.join(paths.skills, "config"), "changed\n");
        await new Promise((resolve) => setTimeout(resolve, 100));
        writeFileSync(path.join(paths.skills, "config"), "one\n");
        await expect(
          service.runPromise(
            Effect.flatMap(ConfigRecovery, (s) =>
              s.confirm({ ...status.candidate, acknowledged: true }),
            ),
          ),
        ).rejects.toThrow();
        expect(
          (await service.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status))).candidate
            .valid,
        ).toBe(false);
      } finally {
        await service.dispose();
      }
    });
    test("dirty at boot or at confirmation cannot be verified", async () => {
      const paths = fixture();
      writeFileSync(path.join(paths.skills, "config"), "dirty\n");
      const first = runtime(paths);

      try {
        const status = await first.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        expect(status.candidate.valid).toBe(false);
        await expect(
          first.runPromise(
            Effect.flatMap(ConfigRecovery, (s) =>
              s.confirm({ ...status.candidate, acknowledged: true }),
            ),
          ),
        ).rejects.toThrow();
      } finally {
        await first.dispose();
      }

      writeFileSync(path.join(paths.skills, "config"), "one\n");
      const second = runtime(paths);

      try {
        const status = await second.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        writeFileSync(path.join(paths.skills, "config"), "dirty again\n");
        await expect(
          second.runPromise(
            Effect.flatMap(ConfigRecovery, (s) =>
              s.confirm({ ...status.candidate, acknowledged: true }),
            ),
          ),
        ).rejects.toThrow();
      } finally {
        await second.dispose();
      }
    });
    test("a failed confirmation cannot retarget the previous verified checkpoint", async () => {
      const paths = fixture();
      mkdirSync(paths.state);
      const target = path.join(paths.state, "verified-checkpoint-v2.json");
      const first = runtime(paths);

      try {
        const status = await first.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        await first.runPromise(
          Effect.flatMap(ConfigRecovery, (s) =>
            s.confirm({ ...status.candidate, acknowledged: true }),
          ),
        );
      } finally {
        await first.dispose();
      }

      const published = readFileSync(target, "utf8");
      // The same state, now owned by a Service whose OpenCode Config root differs.
      const moved = { ...paths, opencode: path.join(path.dirname(paths.opencode), "moved") };

      // The disk refuses to publish any checkpoint file (a failed rename at the last step).
      const refusing = Layer.effect(
        FileSystem.FileSystem,
        Effect.map(FileSystem.FileSystem, (fs) =>
          FileSystem.FileSystem.of({
            ...fs,
            rename: (from, to) =>
              path.basename(to).startsWith("verified-checkpoint-")
                ? Effect.fail(
                    PlatformError.badArgument({
                      module: "FileSystem",
                      method: "rename",
                      description: "checkpoint publication refused",
                    }),
                  )
                : fs.rename(from, to),
          }),
        ),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const second = runtime(moved, refusing);

      try {
        const status = await second.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        await expect(
          second.runPromise(
            Effect.flatMap(ConfigRecovery, (s) =>
              s.confirm({ ...status.candidate, acknowledged: true }),
            ),
          ),
        ).rejects.toThrow();
      } finally {
        await second.dispose();
      }

      expect(readFileSync(target, "utf8")).toBe(published);
      expect(JSON.parse(published).roots).toEqual({
        skills: paths.skills,
        opencode: paths.opencode,
      });
      // No other file now pairs the previous revisions with the moved root.
      expect(readdirSync(paths.state).filter((name) => !name.endsWith(".tmp"))).toEqual([
        "verified-checkpoint-v2.json",
      ]);
    });
    test("invalid persisted checkpoint and explicit invalidation refuse confirmation", async () => {
      const paths = fixture();
      mkdirSync(paths.state);
      writeFileSync(
        path.join(paths.state, "verified-checkpoint-v2.json"),
        JSON.stringify({ version: 2, verified: false }),
      );
      // A rootless legacy checkpoint is neither reported nor migrated.
      writeFileSync(
        path.join(paths.state, "verified-checkpoint-v1.json"),
        JSON.stringify({
          version: 1,
          verified: true,
          bootId: "00000000-0000-4000-8000-000000000000",
          revisions: { skills: null, opencode: null },
        }),
      );
      const service = runtime(paths);

      try {
        const status = await service.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        expect(status.checkpoint).toBeNull();
        await service.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.invalidate));
        await expect(
          service.runPromise(
            Effect.flatMap(ConfigRecovery, (s) =>
              s.confirm({ ...status.candidate, acknowledged: true }),
            ),
          ),
        ).rejects.toThrow();
      } finally {
        await service.dispose();
      }
    });
    test("an unmanaged nonempty Config directory is not an absent clean repo", async () => {
      const paths = fixture();
      mkdirSync(paths.opencode);
      writeFileSync(path.join(paths.opencode, "opencode.json"), "{}\n");
      const service = runtime(paths);

      try {
        const status = await service.runPromise(Effect.flatMap(ConfigRecovery, (s) => s.status));
        expect(status.candidate.valid).toBe(false);
      } finally {
        await service.dispose();
      }
    });
  });
}
