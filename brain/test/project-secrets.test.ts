import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer, ManagedRuntime, Redacted } from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { ChildProcess } from "effect/process";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { ConfigRepoLock } from "../src/config-repos/config-repos.ts";
import { FnoxAge } from "../src/config-repos/fnox-age.ts";
import { ProjectSecrets } from "../src/config-repos/project-secrets.ts";
import { ProjectRouteStore, SandboxRouter } from "../src/routing/router.ts";
import { RoutedSpawner, SandboxSpawners } from "../src/routing/spawner.ts";
import { SandboxFileBackend } from "../src/files/sandbox-files.ts";
import { agentBackend, agentPackage, recordingTransports } from "./files.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function contract(name: string, local: boolean) {
  describe(`ProjectSecrets contract: ${name}`, () => {
    let root = "";
    let a = "";
    let b = "";
    let worktree = "";
    let runtime: ManagedRuntime.ManagedRuntime<ProjectSecrets, never>;
    let brainFiles: Layer.Layer<FileSystem.FileSystem>;
    let worktreeBefore = "";
    const fileCalls: string[] = [];
    const processCalls: string[] = [];
    const transportCalls: string[] = [];

    beforeAll(() => {
      root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "project-secrets-contract-")));
      a = path.join(root, "a");
      b = path.join(root, "b");
      worktree = path.join(root, "worktree");
      const keys = ["brain", "user"].map((name) => path.join(root, name));

      for (const key of keys)
        execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
      const recipients = keys.map((key) => readFileSync(`${key}.pub`, "utf8").trim());

      for (const project of [a, b]) {
        const bare = `${project}.git`;
        git(root, "init", "--bare", "--initial-branch=main", bare);
        git(root, "clone", bare, project);
        git(project, "config", "user.name", "Test");
        git(project, "config", "user.email", "test@example.invalid");
        writeFileSync(
          path.join(project, "fnox.toml"),
          `[providers.age]\ntype = "age"\nrecipients = ${JSON.stringify(recipients)}\n`,
        );
        git(project, "add", "fnox.toml");
        git(project, "commit", "-m", "Initial");
        git(project, "push", "-u", "origin", "main");
      }

      git(a, "worktree", "add", "-b", "other", worktree);
      worktreeBefore = readFileSync(path.join(worktree, "fnox.toml"), "utf8");

      const router = SandboxRouter.layer({
        routes: [
          { prefix: a, sandbox: "a" },
          { prefix: b, sandbox: "b" },
          { prefix: worktree, sandbox: "a" },
        ],
        dataDirectory: path.join(root, "brain"),
      }).pipe(Layer.provide(ProjectRouteStore.layerMemory()), Layer.orDie);

      const recordingFiles = Layer.effect(
        SandboxFileBackend,
        Effect.gen(function* () {
          const backend = yield* SandboxFileBackend;

          return SandboxFileBackend.of((sandbox) => {
            const fs = backend(sandbox);

            return {
              ...fs,
              readFileString: (file, options) => {
                fileCalls.push(`${sandbox}:read:${file}`);

                return fs.readFileString(file, options);
              },
              writeFileString: (file, data, options) => {
                fileCalls.push(`${sandbox}:write:${file}`);

                return fs.writeFileString(file, data, options);
              },
              rename: (from, to) => {
                fileCalls.push(`${sandbox}:rename:${to}`);

                return fs.rename(from, to);
              },
            };
          });
        }),
      ).pipe(Layer.provideMerge(agentBackend(agentPackage, recordingTransports(transportCalls))));

      const recordingSpawner = Layer.effect(
        RoutedSpawner,
        Effect.gen(function* () {
          const routed = yield* RoutedSpawner;

          return RoutedSpawner.of(
            Spawner.make((command) => {
              if (ChildProcess.isStandardCommand(command))
                processCalls.push(`${command.command}:${command.options.cwd}`);

              return routed.spawn(command);
            }),
          );
        }),
      ).pipe(Layer.provide(RoutedSpawner.layer));

      // The local Fnox capability is forbidden from touching either Project path. The fs agent
      // and its child process use a separate backend, even though this fixture shares a disk.
      brainFiles = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;

          const guard = (file: string) => {
            if ([a, b].some((root) => file === root || file.startsWith(`${root}/`)))
              throw new Error("Brain local filesystem accessed a Project path");
          };

          return FileSystem.FileSystem.of({
            ...fs,
            readFileString: (file, options) => {
              guard(file);

              return fs.readFileString(file, options);
            },
            writeFileString: (file, data, options) => {
              guard(file);

              return fs.writeFileString(file, data, options);
            },
            readFile: (file) => {
              guard(file);

              return fs.readFile(file);
            },
            writeFile: (file, data, options) => {
              guard(file);

              return fs.writeFile(file, data, options);
            },
            rename: (from, to) => {
              guard(from);
              guard(to);

              return fs.rename(from, to);
            },
            realPath: (file) => {
              guard(file);

              return fs.realPath(file);
            },
            stat: (file) => {
              guard(file);

              return fs.stat(file);
            },
          });
        }),
      ).pipe(Layer.provide(NodeServices.layer));

      const implementation: Layer.Layer<
        ProjectSecrets,
        never,
        SandboxRouter | ConfigRepoLock | FnoxAge
      > = local
        ? ProjectSecrets.layerTest
        : ProjectSecrets.layer.pipe(
            Layer.provideMerge(recordingSpawner),
            Layer.provideMerge(SandboxSpawners.layer),
            Layer.provideMerge(recordingFiles),
          );

      const layer = implementation.pipe(
        Layer.provideMerge(router),
        Layer.provideMerge(ConfigRepoLock.layer),
        Layer.provideMerge(
          FnoxAge.layer("fnox").pipe(Layer.provide(brainFiles), Layer.provide(NodeServices.layer)),
        ),
      );

      runtime = ManagedRuntime.make(layer);
    }, 60000);

    afterAll(async () => {
      await runtime.dispose();
      rmSync(root, { recursive: true, force: true });
    });

    test("sets independent encrypted values and lists/removes only in the selected Project", async () => {
      await expect(
        Effect.runPromise(
          Effect.flatMap(FileSystem.FileSystem, (fs) =>
            fs.readFileString(path.join(a, "fnox.toml")),
          ).pipe(Effect.provide(brainFiles)),
        ),
      ).rejects.toThrow("Brain local filesystem accessed a Project path");

      const run = <A>(
        f: (
          service: ProjectSecrets["Service"],
        ) => Effect.Effect<A, import("../src/config-repos/secrets.ts").SecretError>,
      ) => runtime.runPromise(Effect.flatMap(ProjectSecrets, f));

      await run((s) => s.set(a, "SHARED", Redacted.make("contract-a-plaintext")));
      await run((s) => s.set(b, "SHARED", Redacted.make("contract-b-plaintext")));
      expect(await run((s) => s.names(a))).toEqual(["SHARED"]);
      expect(await run((s) => s.names(b))).toEqual(["SHARED"]);

      if (!local) {
        for (const [sandbox, project] of [
          ["a", a],
          ["b", b],
        ]) {
          expect(fileCalls).toContain(`${sandbox}:read:${project}/fnox.toml`);
          expect(fileCalls).toContain(`${sandbox}:rename:${project}/fnox.toml`);
          expect(fileCalls.some((call) => call.startsWith(`${sandbox}:write:${project}/`))).toBe(
            true,
          );
          expect(processCalls).toContain(`git:${project}`);
        }

        expect(processCalls.every((call) => call === `git:${a}` || call === `git:${b}`)).toBe(true);
        expect(transportCalls).toContain("a");
        expect(transportCalls).toContain("b");
      }

      expect(readFileSync(path.join(a, "fnox.toml"), "utf8")).not.toContain("contract-a-plaintext");
      expect(readFileSync(path.join(b, "fnox.toml"), "utf8")).not.toContain("contract-b-plaintext");
      expect(git(a, "rev-parse", "HEAD")).toBe(git(a, "rev-parse", "@{upstream}"));
      expect(git(b, "rev-parse", "HEAD")).toBe(git(b, "rev-parse", "@{upstream}"));
      await run((s) => s.remove(a, "SHARED"));
      expect(await run((s) => s.names(a))).toEqual([]);
      expect(await run((s) => s.names(b))).toEqual(["SHARED"]);
    }, 60000);

    test("rejects unrouted roots, subdirectories, symlinks and linked worktrees", async () => {
      const names = (directory: string) =>
        runtime.runPromise(Effect.flatMap(ProjectSecrets, (s) => s.names(directory)));

      for (const directory of [
        root,
        "/",
        "relative",
        path.join(a, "sub"),
        path.join(root, "unknown"),
      ])
        await expect(names(directory)).rejects.toThrow();
      await expect(names(worktree)).rejects.toThrow("linked worktrees are not supported");
      const parentBefore = readFileSync(path.join(a, "fnox.toml"), "utf8");
      await expect(
        runtime.runPromise(
          Effect.flatMap(ProjectSecrets, (s) =>
            s.set(worktree, "DENIED", Redacted.make("never-written")),
          ),
        ),
      ).rejects.toThrow("linked worktrees are not supported");
      expect(readFileSync(path.join(a, "fnox.toml"), "utf8")).toBe(parentBefore);
      expect(readFileSync(path.join(worktree, "fnox.toml"), "utf8")).toBe(worktreeBefore);
      const config = path.join(b, "fnox.toml");
      renameSync(config, `${config}.saved`);
      symlinkSync(path.join(a, "fnox.toml"), config);
      await expect(names(b)).rejects.toThrow("not a symlink");
      rmSync(config);
      renameSync(`${config}.saved`, config);
      const dotgit = path.join(b, ".git");
      renameSync(dotgit, `${dotgit}.saved`);
      symlinkSync(path.join(a, ".git"), dotgit);
      await expect(names(b)).rejects.toThrow("local .git directory");
      rmSync(dotgit);
      renameSync(`${dotgit}.saved`, dotgit);
    }, 60000);
  });
}

contract("routed fs agent and Sandbox spawner", false);

contract("local files and direct Sandbox spawner", true);
