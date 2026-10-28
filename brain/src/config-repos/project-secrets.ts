import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { isCanonicalDirectory } from "@remote-opencode/contracts";
import { Context, Effect, FileSystem, Layer, Redacted, Semaphore, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import { LocalFileBackend } from "../files/local.ts";
import { SandboxRouter } from "../routing/router.ts";
import { BrainSpawner, RoutedSpawner, SandboxSpawners } from "../routing/spawner.ts";
import { ConfigRepoLock } from "./config-repos.ts";
import { FnoxAge } from "./fnox-age.ts";
import { SecretError, Secrets } from "./secrets.ts";

export interface ProjectSecretsInterface {
  readonly names: (directory: string) => Effect.Effect<readonly string[], SecretError>;
  readonly set: (
    directory: string,
    name: string,
    value: Redacted.Redacted<string>,
  ) => Effect.Effect<void, SecretError>;
  readonly remove: (directory: string, name: string) => Effect.Effect<void, SecretError>;
}

/** Project files and Git run on the selected Sandbox; encryption runs on the Brain. */
export class ProjectSecrets extends Context.Service<ProjectSecrets, ProjectSecretsInterface>()(
  "@remote-opencode/ProjectSecrets",
) {
  static readonly layer = Layer.effect(
    ProjectSecrets,
    Effect.gen(function* () {
      const router = yield* SandboxRouter;
      const files = yield* SandboxFileBackend;
      const spawner = yield* RoutedSpawner;
      const fnox = yield* FnoxAge;
      const lock = yield* ConfigRepoLock;
      const gate = yield* Semaphore.make(1);
      const fail = (reason: string) => new SecretError({ reason });

      const git = Effect.fn("ProjectSecrets.validateGit")(function* (
        directory: string,
        args: readonly string[],
      ) {
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make("git", args, {
                cwd: directory,
                env: { GIT_TERMINAL_PROMPT: "0" },
                extendEnv: true,
              }),
            );

            const [code, out] = yield* Effect.all(
              [
                child.exitCode,
                Stream.mkString(Stream.decodeText(child.stdout)),
                Stream.runDrain(child.stderr),
              ],
              { concurrency: 3 },
            );

            if (Number(code) !== 0) return yield* fail("Cannot verify Project Git root");

            return out.trim();
          }),
        ).pipe(
          Effect.timeout("60 seconds"),
          Effect.mapError(() => fail("Cannot verify Project Git root")),
        );
      });

      const run = Effect.fn("ProjectSecrets.run")(function* <A>(
        directory: string,
        operation: (secrets: Secrets["Service"]) => Effect.Effect<A, SecretError>,
      ) {
        return yield* gate.withPermits(1)(
          Effect.scoped(
            Effect.gen(function* () {
              if (!isCanonicalDirectory(directory) || !(yield* router.isPrefix(directory)))
                return yield* fail("Select an exact routed Project working-copy root");
              const sandbox = yield* router.sandboxFor(directory);

              if (!sandbox) return yield* fail("Project is not routed to a Sandbox");
              const fs = files(sandbox);

              const real = yield* fs
                .realPath(directory)
                .pipe(Effect.mapError(() => fail("Cannot resolve Project root on Sandbox")));

              if (real !== directory) return yield* fail("Project root must not contain symlinks");
              const dotgit = path.posix.join(directory, ".git");

              const gitInfo = yield* fs
                .lstat(dotgit)
                .pipe(
                  Effect.mapError(() =>
                    fail(
                      "Project must have a local .git directory; linked worktrees are not supported",
                    ),
                  ),
                );

              if (
                gitInfo.type !== "Directory" ||
                (yield* fs
                  .realPath(dotgit)
                  .pipe(Effect.mapError(() => fail("Cannot resolve Git directory")))) !== dotgit
              )
                return yield* fail(
                  "Project must have a local .git directory; linked worktrees are not supported",
                );
              const config = path.posix.join(directory, "fnox.toml");

              const info = yield* fs
                .lstat(config)
                .pipe(
                  Effect.mapError(() =>
                    fail("Project must have a tracked fnox.toml with age recipients"),
                  ),
                );

              if (
                info.type !== "File" ||
                (yield* fs
                  .realPath(config)
                  .pipe(Effect.mapError(() => fail("Cannot resolve fnox.toml")))) !== config
              )
                return yield* fail("Project fnox.toml must be a regular file, not a symlink");
              const top = yield* git(directory, ["rev-parse", "--show-toplevel"]);
              const common = yield* git(directory, ["rev-parse", "--git-common-dir"]);
              const gitdir = yield* git(directory, ["rev-parse", "--absolute-git-dir"]);
              yield* git(directory, ["ls-files", "--error-unmatch", "--", "fnox.toml"]).pipe(
                Effect.mapError(() => fail("Project fnox.toml must already be tracked")),
              );

              const commonReal = yield* fs
                .realPath(path.posix.resolve(directory, common))
                .pipe(Effect.mapError(() => fail("Cannot resolve Git common directory")));

              if (top !== directory || gitdir !== dotgit || commonReal !== dotgit)
                return yield* fail("Git metadata must belong to the selected Project root");

              const context = yield* Layer.build(
                Secrets.layer(directory).pipe(
                  Layer.provide(
                    Layer.mergeAll(
                      Layer.succeed(FileSystem.FileSystem, fs),
                      Layer.succeed(ChildProcessSpawner, spawner),
                      Layer.succeed(FnoxAge, fnox),
                      Layer.succeed(ConfigRepoLock, lock),
                    ),
                  ),
                ),
              );

              return yield* operation(Context.get(context, Secrets));
            }),
          ),
        );
      });

      return ProjectSecrets.of({
        names: (directory) => run(directory, (secrets) => secrets.names),
        set: (directory, name, value) => run(directory, (secrets) => secrets.set(name, value)),
        remove: (directory, name) => run(directory, (secrets) => secrets.remove(name)),
      });
    }),
  );
  /** Local disk and direct local Sandbox processes, retaining the same routing and policy. */
  static readonly layerTest = ProjectSecrets.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        LocalFileBackend,
        RoutedSpawner.layer.pipe(Layer.provide(SandboxSpawners.layerTest)),
      ),
    ),
    Layer.provideMerge(BrainSpawner.layer),
    Layer.provideMerge(NodeServices.layer),
  );
}
