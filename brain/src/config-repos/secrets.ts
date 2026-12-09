import path from "node:path";
import { parse, stringify } from "smol-toml";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Predicate,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { ConfigRepoLock } from "./config-repos.ts";
import { FnoxAge } from "./fnox-age.ts";

const SecretName = Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]{0,127}$/));

const FnoxDocument = Schema.Struct({
  providers: Schema.Struct({
    age: Schema.Struct({ type: Schema.Literal("age"), recipients: Schema.Array(Schema.String) }),
  }),
  secrets: Schema.optional(
    Schema.Record(
      SecretName,
      Schema.Struct({
        provider: Schema.Literal("age"),
        value: Schema.String,
        description: Schema.optional(Schema.String),
      }),
    ),
  ),
});

export class SecretError extends Schema.TaggedError<SecretError>()("SecretError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export interface SecretsInterface {
  readonly names: Effect.Effect<readonly string[], SecretError>;
  readonly set: (
    name: string,
    value: Redacted.Redacted<string>,
  ) => Effect.Effect<void, SecretError>;
  readonly remove: (name: string) => Effect.Effect<void, SecretError>;
  readonly tokenStatus: Effect.Effect<
    {
      readonly configured: boolean;
      readonly expiresAt?: string;
      readonly handoff?: "not-applied" | "restart-required";
      /** The Brain's live Sprites token expires within 30 days, or could not be checked. */
      readonly warning?: string;
    },
    SecretError
  >;
  readonly replaceToken: (
    value: Redacted.Redacted<string>,
    expiresAt: string,
  ) => Effect.Effect<void, SecretError>;
  readonly applyToken: Effect.Effect<void, SecretError>;
}

/**
 * Who writes the Brain's token file: the Config repo's `SPRITE_TOKEN` (Sprites 1), or
 * `tooling/sprites-tokens.ts rotate brain` (Sprites 2), in which case the Config repo's token is
 * never applied, so a restart cannot put an older, possibly revoked, token back.
 */
export type TokenOwner = "config-repo" | "rotation";

const ROTATION_OWNS_TOKEN =
  "On Sprites 2 `tooling/sprites-tokens.ts rotate brain` owns the Brain token file; the Config repo's SPRITE_TOKEN is not applied";

/** Owns only age-backed named values; never returns or logs values or child output. */
export class Secrets extends Context.Service<Secrets, SecretsInterface>()(
  "@remote-opencode/Secrets",
) {
  static readonly layer = (
    repo: string,
    tokenFile?: string,
    tokenOwner: TokenOwner = "config-repo",
  ) =>
    Layer.effect(
      Secrets,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner;
        const fnox = yield* FnoxAge;
        const lock = yield* ConfigRepoLock;
        const applied = yield* Ref.make<string | undefined>(undefined);
        const fail = (reason: string) => new SecretError({ reason });
        const config = path.join(repo, "fnox.toml");

        const read = Effect.fn("Secrets.read")(function* () {
          const text = yield* fs
            .readFileString(config)
            .pipe(Effect.mapError(() => fail("Cannot read tracked fnox.toml")));

          const doc = yield* Effect.try({
            try: () =>
              parse(text, {
                integersAsBigInt: true,
                useLegacyDate: false,
                unsafeKeyBehaviour: "throw",
              }),
            catch: () => fail("Invalid fnox.toml"),
          });

          const owned = yield* Schema.decodeUnknownEffect(FnoxDocument)(doc).pipe(
            Effect.mapError(() =>
              fail("fnox.toml must configure an age provider and age-backed Secrets"),
            ),
          );

          if (new Set(owned.providers.age.recipients).size < 2)
            return yield* fail("Configure distinct Brain and User age recipients");

          for (const secret of Object.values(owned.secrets ?? {})) {
            if (
              !Buffer.from(secret.value, "base64")
                .subarray(0, 22)
                .equals(Buffer.from("age-encryption.org/v1\n"))
            )
              return yield* fail("fnox.toml contains a Secret that is not age ciphertext");
          }

          return { text, doc, owned };
        });

        const git = Effect.fn("Secrets.git")(function* (args: readonly string[]) {
          return yield* Effect.scoped(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make("git", args, {
                  cwd: repo,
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

              return { code: Number(code), stdout };
            }),
          ).pipe(
            Effect.timeout("60 seconds"),
            Effect.mapError(() =>
              fail("Git operation failed; check repository state and Connector"),
            ),
          );
        });

        const applyToken = Effect.fn("Secrets.applyToken")(function* () {
          if (!tokenFile || !path.isAbsolute(tokenFile))
            return yield* fail("Sandbox token file is not configured");
          const document = yield* read();
          const entry = document.owned.secrets?.SPRITE_TOKEN;

          if (!entry) return yield* fail("Brain token is not configured");

          const token = yield* fnox
            .decrypt(config, "SPRITE_TOKEN")
            .pipe(
              Effect.mapError(() =>
                fail("Cannot decrypt Brain token; previous token file is unchanged"),
              ),
            );

          if (!Redacted.value(token))
            return yield* fail("Brain token is empty; previous token file is unchanged");
          yield* Effect.scoped(
            Effect.gen(function* () {
              const temp = yield* fs.makeTempFileScoped({
                directory: path.dirname(tokenFile),
                prefix: ".sandbox-token-",
              });

              yield* fs.chmod(temp, 0o600);
              yield* fs.writeFileString(temp, Redacted.value(token));
              yield* fs.rename(temp, tokenFile);
            }),
          ).pipe(
            Effect.mapError(() =>
              fail("Cannot replace Brain token file; previous token file is unchanged"),
            ),
          );
          yield* Ref.set(applied, entry.value);
        });

        const mutate = Effect.fn("Secrets.mutate")(function* (
          name: string,
          value?: Redacted.Redacted<string>,
          expiresAt?: string,
        ) {
          yield* Schema.decodeUnknownEffect(SecretName)(name).pipe(
            Effect.mapError(() => fail("Invalid Secret name")),
          );
          const status = yield* git(["status", "--porcelain=v1", "--untracked-files=normal"]);

          if (status.code || status.stdout)
            return yield* fail(
              "Repository has local changes; preserve or commit them before managing Secrets",
            );
          const tracked = yield* git(["ls-files", "--error-unmatch", "--", "fnox.toml"]);

          if (tracked.code)
            return yield* fail("fnox.toml must already be tracked in the repository");
          const branch = yield* git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
          const branchName = branch.stdout.trim();

          if (branch.code || !branchName || branchName.includes("\n"))
            return yield* fail(
              "Repository must have an attached branch with one configured upstream",
            );
          const remote = yield* git(["config", "--get-all", `branch.${branchName}.remote`]);
          const merge = yield* git(["config", "--get-all", `branch.${branchName}.merge`]);
          const remoteName = remote.stdout.trim();
          const upstream = merge.stdout.trim();

          if (
            remote.code ||
            merge.code ||
            !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remoteName) ||
            !upstream.startsWith("refs/heads/") ||
            upstream.includes("\n")
          )
            return yield* fail("Repository must have one configured remote branch as upstream");
          const ref = yield* git(["check-ref-format", upstream]);
          const remotes = yield* git(["remote"]);

          if (ref.code || remotes.code || !remotes.stdout.split("\n").includes(remoteName))
            return yield* fail("Repository upstream is not a configured remote branch");
          const before = yield* read();
          const entries = before.doc.secrets ?? {};

          if (!Predicate.isObject(entries)) return yield* fail("Invalid Secret table");

          if (value) {
            const ciphertext = yield* fnox
              .encrypt(before.owned.providers.age.recipients, value)
              .pipe(Effect.mapError(() => fail("Secret encryption failed")));

            const existing = entries[name];

            if (existing !== undefined && !Predicate.isObject(existing))
              return yield* fail("Invalid Secret entry");
            const entry = existing ?? {};
            Reflect.set(entry, "provider", "age");
            Reflect.set(entry, "value", ciphertext);

            if (expiresAt) Reflect.set(entry, "description", `Brain token expiry: ${expiresAt}`);
            Reflect.set(entries, name, entry);
          } else {
            if (!Object.hasOwn(entries, name)) return yield* fail("Secret does not exist");
            Reflect.deleteProperty(entries, name);
          }

          Reflect.set(before.doc, "secrets", entries);

          const next = yield* Effect.try({
            try: () => stringify(before.doc, { numbersAsFloat: true }),
            catch: () => fail("Cannot encode fnox.toml"),
          });

          const current = yield* fs
            .readFileString(config)
            .pipe(Effect.mapError(() => fail("Cannot read fnox.toml")));

          if (current !== before.text)
            return yield* fail("fnox.toml changed concurrently; retry without discarding edits");

          const temp = yield* fs
            .makeTempFileScoped({ directory: repo, prefix: ".fnox-update-" })
            .pipe(Effect.mapError(() => fail("Cannot write fnox.toml")));

          yield* fs
            .writeFileString(temp, next, { mode: 0o600 })
            .pipe(Effect.mapError(() => fail("Cannot write fnox.toml")));
          yield* fs
            .rename(temp, config)
            .pipe(Effect.mapError(() => fail("Cannot replace fnox.toml")));

          const base = yield* git(["rev-parse", "--verify", "HEAD"]);
          const baseRevision = base.stdout.trim();

          if (base.code || !/^[a-f0-9]{40,64}$/.test(baseRevision))
            return yield* fail(
              "Secret update was saved locally but the original revision could not be verified",
            );

          const commit = yield* git([
            "-c",
            "core.hooksPath=/dev/null",
            "commit",
            "--only",
            "-m",
            "Update encrypted Secrets",
            "--",
            "fnox.toml",
          ]);

          if (commit.code)
            return yield* fail(
              "Secret update was saved locally but could not be committed; preserve fnox.toml and inspect Git state",
            );
          const head = yield* git(["rev-parse", "--verify", "HEAD"]);
          const revision = head.stdout.trim();

          if (head.code || !/^[a-f0-9]{40,64}$/.test(revision))
            return yield* fail(
              "Encrypted Secret commit was saved locally but its revision could not be verified",
            );
          const parent = yield* git(["rev-parse", "--verify", `${revision}^`]);
          const files = yield* git(["diff-tree", "--no-commit-id", "--name-only", "-r", revision]);
          const committed = yield* git(["show", `${revision}:fnox.toml`]);

          if (
            parent.code ||
            parent.stdout.trim() !== baseRevision ||
            files.code ||
            files.stdout.trim() !== "fnox.toml" ||
            committed.code ||
            committed.stdout !== next
          )
            return yield* fail(
              "Encrypted Secret commit was saved locally but Git changed concurrently; refusing to push",
            );

          const push = yield* git([
            "-c",
            `remote.${remoteName}.mirror=false`,
            "push",
            "--no-follow-tags",
            "--no-prune",
            "--recurse-submodules=no",
            "--",
            remoteName,
            `${revision}:${upstream}`,
          ]);

          if (push.code)
            return yield* fail(
              "Encrypted Secret commit was saved locally but push failed; sync and retry push",
            );
        });

        const service = Secrets.of({
          names: lock.withLock(
            read().pipe(Effect.map(({ owned }) => Object.keys(owned.secrets ?? {}).sort())),
          ),
          set: (name, value) =>
            name === "SPRITE_TOKEN"
              ? Effect.fail(fail("Use token replacement with expiry"))
              : lock.withLock(Effect.scoped(mutate(name, value))),
          remove: (name) =>
            name === "SPRITE_TOKEN"
              ? Effect.fail(fail("Use token replacement with expiry"))
              : lock.withLock(Effect.scoped(mutate(name))),
          tokenStatus: lock.withLock(
            Effect.gen(function* () {
              const { owned } = yield* read();
              const entry = owned.secrets?.SPRITE_TOKEN;

              const handoff =
                entry && (yield* Ref.get(applied)) === entry.value
                  ? ("restart-required" as const)
                  : ("not-applied" as const);

              const match = entry?.description?.match(
                /^Brain token expiry: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/,
              );

              return match?.[1]
                ? { configured: true, expiresAt: match[1], handoff }
                : { configured: !!entry, handoff };
            }),
          ),
          applyToken: lock.withLock(applyToken()),
          replaceToken: (value, expiresAt) =>
            lock.withLock(
              Effect.scoped(
                Effect.gen(function* () {
                  const parsed = new Date(expiresAt);

                  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== expiresAt)
                    return yield* fail(
                      "Token expiry must be an ISO UTC timestamp with milliseconds",
                    );
                  yield* mutate("SPRITE_TOKEN", value, expiresAt);
                  yield* Ref.set(applied, undefined);
                  yield* applyToken();
                }),
              ),
            ),
        });

        if (tokenOwner === "config-repo") return service;

        return Secrets.of({
          ...service,
          // The live token's expiry is the `warning` the Brain adds from `tokens/self`.
          tokenStatus: Effect.succeed({ configured: true }),
          applyToken: Effect.fail(fail(ROTATION_OWNS_TOKEN)),
          replaceToken: () => Effect.fail(fail(ROTATION_OWNS_TOKEN)),
        });
      }),
    );
}
