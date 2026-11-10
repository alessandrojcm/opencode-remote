import path from "node:path";
import { Context, Effect, FileSystem, Layer, Schema, Semaphore, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export type ConfigRepoKind = "skills" | "opencode";

export interface ConfigRepoStatus {
  readonly kind: ConfigRepoKind;
  readonly attached: boolean;
  readonly revision?: string;
  readonly dirty: boolean;
  readonly conflict: boolean;
  readonly recoveryPinned?: boolean;
}

export class ConfigRepoError extends Schema.TaggedError<ConfigRepoError>()("ConfigRepoError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export interface ConfigReposInterface {
  readonly attach: (kind: ConfigRepoKind, url: string) => Effect.Effect<void, ConfigRepoError>;
  readonly status: (kind: ConfigRepoKind) => Effect.Effect<ConfigRepoStatus, ConfigRepoError>;
  readonly sync: (kind: ConfigRepoKind) => Effect.Effect<ConfigRepoStatus, ConfigRepoError>;
  readonly startupSync: (kind: ConfigRepoKind) => Effect.Effect<ConfigRepoStatus, ConfigRepoError>;
  readonly syncAll: Effect.Effect<readonly ConfigRepoStatus[], ConfigRepoError>;
  /** Names only; the Blueprint format and version contract are intentionally unspecified. */
  readonly discoverBlueprints: Effect.Effect<readonly string[], ConfigRepoError>;
  /** The attached checkout's `origin` URL, so Project creation can refuse Config repos. */
  readonly origin: (kind: ConfigRepoKind) => Effect.Effect<string | undefined, ConfigRepoError>;
}

export interface ConfigRepoPaths {
  readonly skills: string;
  readonly opencode: string;
  readonly state: string;
}

/** Serializes all product mutations of Config repos, including Secret writes. */
export class ConfigRepoLock extends Context.Service<
  ConfigRepoLock,
  {
    readonly withLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@remote-opencode/ConfigRepoLock") {
  static readonly layer = Layer.effect(
    ConfigRepoLock,
    Effect.gen(function* () {
      const lock = yield* Semaphore.make(1);

      return ConfigRepoLock.of({ withLock: lock.withPermits(1) });
    }),
  );
}

const kinds: readonly ConfigRepoKind[] = ["skills", "opencode"];
const sha = /^[a-f0-9]{40,64}$/;

const githubUrl = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** User-owned checkouts only. No method here is registered as an agent tool. */
export class ConfigRepos extends Context.Service<ConfigRepos, ConfigReposInterface>()(
  "@remote-opencode/ConfigRepos",
) {
  static readonly layer = (paths: ConfigRepoPaths) => makeLayer(paths);
  /** The same policy and implementation; tests supply an isolated Git URL rewrite. */
  static readonly layerTest = (paths: ConfigRepoPaths) => makeLayer(paths);
}

const makeLayer = (paths: ConfigRepoPaths) =>
  Layer.effect(
    ConfigRepos,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner;
      const lock = yield* ConfigRepoLock;
      const failure = (reason: string) => new ConfigRepoError({ reason });

      const pinPath = (kind: ConfigRepoKind) =>
        path.join(paths.state, "recovery-pins", `${kind}.json`);

      const pinned = (kind: ConfigRepoKind) =>
        fs
          .exists(pinPath(kind))
          .pipe(
            Effect.mapError(() => failure("Cannot inspect recovery pin; startup sync refused")),
          );

      const clearPin = Effect.fn("ConfigRepos.clearRecoveryPin")(function* (kind: ConfigRepoKind) {
        if (yield* pinned(kind))
          yield* fs
            .remove(pinPath(kind))
            .pipe(Effect.mapError(() => failure("Cannot clear recovery pin")));
      });

      // Never propagate git output: it can include credentials, file contents or remote URLs.
      const git = Effect.fn("ConfigRepos.git")(function* (cwd: string, args: readonly string[]) {
        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make("git", args, {
                cwd,
                env: { GIT_TERMINAL_PROMPT: "0" },
                extendEnv: true,
              }),
            );

            const [code, stdout] = yield* Effect.all(
              [
                child.exitCode,
                Stream.mkString(Stream.decodeText(child.stdout)),
                Stream.runDrain(child.stderr),
              ],
              { concurrency: 3 },
            );

            return { code: Number(code), stdout: stdout.trim() };
          }),
        ).pipe(
          Effect.timeout("60 seconds"),
          Effect.mapError(() =>
            failure("Git could not complete; check connectivity and Git state"),
          ),
        );

        return result;
      });

      const present = (kind: ConfigRepoKind) =>
        fs
          .exists(path.join(paths[kind], ".git"))
          .pipe(Effect.mapError(() => failure("Cannot inspect Config repo")));

      const status = Effect.fn("ConfigRepos.status")(function* (kind: ConfigRepoKind) {
        const recoveryPinned = yield* pinned(kind);

        const addPin = (value: ConfigRepoStatus): ConfigRepoStatus =>
          recoveryPinned ? { ...value, recoveryPinned: true } : value;

        if (!(yield* present(kind)))
          return addPin({
            kind,
            attached: false,
            dirty: false,
            conflict: false,
          });
        const root = paths[kind];

        const [head, changes, unmerged, rebaseMerge, rebaseApply] = yield* Effect.all([
          git(root, ["rev-parse", "--verify", "HEAD"]),
          git(root, ["status", "--porcelain=v1", "--untracked-files=normal"]),
          git(root, ["diff", "--name-only", "--diff-filter=U"]),
          fs.exists(path.join(root, ".git", "rebase-merge")),
          fs.exists(path.join(root, ".git", "rebase-apply")),
        ]).pipe(Effect.mapError(() => failure("Cannot inspect Config repo")));

        if (head.code || changes.code || unmerged.code || !sha.test(head.stdout))
          return yield* failure("Cannot inspect Config repo; check Git state");

        return addPin({
          kind,
          attached: true,
          revision: head.stdout,
          dirty: !!changes.stdout,
          conflict: rebaseMerge || rebaseApply || !!unmerged.stdout,
        });
      });

      const sync = Effect.fn("ConfigRepos.sync")(function* (kind: ConfigRepoKind) {
        const before = yield* status(kind);

        if (!before.attached) return before;

        if (before.conflict)
          return yield* failure(
            `${kind} has an unfinished rebase or unresolved conflicts; resolve them before syncing`,
          );
        // Autostash handles tracked edits. Git refuses rather than overwrites conflicting untracked files.
        const pull = yield* git(paths[kind], ["pull", "--rebase", "--autostash", "--no-edit"]);

        if (pull.code) {
          const after = yield* status(kind);

          return yield* failure(
            after.conflict
              ? `${kind} sync stopped during rebase; resolve the conflict and continue the rebase`
              : `${kind} sync failed; check connectivity, upstream and local edits. Git preserved the checkout`,
          );
        }

        const after = yield* status(kind);

        if (after.conflict)
          return yield* failure(
            `${kind} sync applied remote changes but local edits conflict; resolve them (Git retains the autostash)`,
          );

        return after;
      });

      return ConfigRepos.of({
        attach: (kind, url) =>
          lock.withLock(
            Effect.gen(function* () {
              if (!githubUrl.test(url))
                return yield* failure("Config repo URL must be a credential-free GitHub HTTPS URL");
              const target = paths[kind];

              if (
                yield* fs
                  .exists(target)
                  .pipe(Effect.mapError(() => failure("Cannot inspect Config repo destination")))
              ) {
                const entries = yield* fs
                  .readDirectory(target)
                  .pipe(Effect.mapError(() => failure("Cannot inspect Config repo destination")));

                if (entries.length > 0)
                  return yield* failure(
                    `${kind} destination already exists; refusing to replace it`,
                  );
              }

              yield* fs
                .makeDirectory(path.dirname(target), { recursive: true })
                .pipe(Effect.mapError(() => failure("Cannot create Config repo parent directory")));
              const clone = yield* git(path.dirname(target), ["clone", "--", url, target]);

              if (clone.code)
                return yield* failure(
                  `${kind} clone failed; check Connector access and repository URL`,
                );
              yield* clearPin(kind);
            }),
          ),
        status,
        startupSync: (kind) =>
          lock.withLock(
            Effect.gen(function* () {
              if (yield* pinned(kind)) return yield* status(kind);

              return yield* sync(kind);
            }),
          ),
        sync: (kind) =>
          lock.withLock(
            Effect.gen(function* () {
              yield* sync(kind);
              yield* clearPin(kind);

              return yield* status(kind);
            }),
          ),
        syncAll: lock.withLock(
          Effect.forEach(kinds, (kind) =>
            Effect.gen(function* () {
              yield* sync(kind);
              yield* clearPin(kind);

              return yield* status(kind);
            }),
          ),
        ),
        origin: Effect.fn("ConfigRepos.origin")(function* (kind: ConfigRepoKind) {
          if (!(yield* present(kind))) return undefined;

          const remote = yield* git(paths[kind], ["remote", "get-url", "origin"]);

          return remote.code === 0 && remote.stdout ? remote.stdout : undefined;
        }),
        discoverBlueprints: Effect.gen(function* () {
          if (!(yield* present("opencode"))) return [];
          const directory = path.join(paths.opencode, "blueprints");

          if (
            !(yield* fs
              .exists(directory)
              .pipe(Effect.mapError(() => failure("Cannot inspect Blueprints"))))
          )
            return [];

          return (yield* fs
            .readDirectory(directory)
            .pipe(Effect.mapError(() => failure("Cannot inspect Blueprints")))).sort();
        }),
      });
    }),
  );
