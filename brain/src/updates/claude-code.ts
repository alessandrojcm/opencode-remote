import { Context, Effect, Layer, Ref, Schema, Semaphore, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

/** The npm package host setup installs (`tooling/deploy/setup-host.sh`). */
export const CLAUDE_CODE_PACKAGE = "@anthropic-ai/claude-code";

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

/** What a User may ask for: an exact version or an npm dist-tag such as `latest`. */
const REQUESTED = /^(?:\d+\.\d+\.\d+|[a-z][a-z0-9-]*)$/;

/** An update did not happen. Credential-safe: never npm's own output. */
export class UpdateError extends Schema.TaggedError<UpdateError>()("UpdateError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export interface ClaudeCodeInstall {
  /** The exact version now on the Brain's PATH. */
  readonly version: string;
  /** The version it replaced; undefined when none was installed. */
  readonly previous: string | undefined;
}

export interface ClaudeCodeInterface {
  /**
   * Installs `requested` (an exact version or a dist-tag such as `latest`) as the `claude` the
   * Claude agent provider spawns, and verifies it. A failed verification reinstalls the previous
   * version. One install at a time.
   */
  readonly install: (requested: string) => Effect.Effect<ClaudeCodeInstall, UpdateError>;
}

export interface ClaudeCodeOptions {
  /** The npm `--prefix` holding `bin/claude`: `~/.local`, first on the Brain Service's PATH. */
  readonly prefix: string;
  /** The npm executable; tests point it at a fake. */
  readonly npm?: string;
}

/** Claude Code on the Brain host. */
export class ClaudeCode extends Context.Service<ClaudeCode, ClaudeCodeInterface>()(
  "@remote-opencode/ClaudeCode",
) {
  /** npm installs into `prefix`, exactly as host setup does. */
  static readonly layer = (options: ClaudeCodeOptions) =>
    Layer.effect(
      ClaudeCode,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner;
        const lock = yield* Semaphore.make(1);
        const npm = options.npm ?? "npm";
        const claude = `${options.prefix}/bin/claude`;

        /** Runs to completion; stdout trimmed, stderr discarded (it can echo registry URLs). */
        const run = (command: string, args: readonly string[]) =>
          Effect.scoped(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(command, args, { stdin: "ignore", extendEnv: true }),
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
            Effect.timeout("5 minutes"),
            Effect.orElseSucceed(() => ({ code: -1, stdout: "" })),
          );

        const installed = run(claude, ["--version"]).pipe(
          Effect.map(({ code, stdout }) =>
            code === 0 ? /^(\d+\.\d+\.\d+) \(Claude Code\)$/.exec(stdout)?.[1] : undefined,
          ),
        );

        const resolve = Effect.fn("ClaudeCode.resolve")(function* (requested: string) {
          const { code, stdout } = yield* run(npm, [
            "view",
            `${CLAUDE_CODE_PACKAGE}@${requested}`,
            "version",
          ]);

          // `npm view` of a range prints one line per match; an exact version or tag prints one.
          if (code !== 0 || !EXACT_VERSION.test(stdout))
            return yield* new UpdateError({
              reason: `npm has no ${CLAUDE_CODE_PACKAGE}@${requested}`,
            });

          return stdout;
        });

        const npmInstall = (version: string) =>
          run(npm, [
            "install",
            "--global",
            "--prefix",
            options.prefix,
            `--allow-scripts=${CLAUDE_CODE_PACKAGE}`,
            `${CLAUDE_CODE_PACKAGE}@${version}`,
          ]);

        const install = Effect.fn("ClaudeCode.install")(function* (requested: string) {
          if (!REQUESTED.test(requested))
            return yield* new UpdateError({
              reason: "Give an exact version (X.Y.Z) or an npm dist-tag such as latest",
            });

          const version = yield* resolve(requested);
          const previous = yield* installed;

          if (previous === version) return { version, previous };

          const installedNow = yield* npmInstall(version).pipe(Effect.andThen(installed));

          if (installedNow === version) return { version, previous };

          if (previous !== undefined) yield* npmInstall(previous);

          return yield* new UpdateError({
            reason:
              previous === undefined
                ? `Claude Code ${version} did not install`
                : `Claude Code ${version} did not install; ${previous} was reinstalled`,
          });
        });

        return ClaudeCode.of({ install: (requested) => lock.withPermit(install(requested)) });
      }),
    );

  /** No install prefix is known (`BRAIN_TOOL_PREFIX` and `HOME` unset). */
  static readonly layerUnavailable = Layer.succeed(
    ClaudeCode,
    ClaudeCode.of({
      install: () =>
        Effect.fail(
          new UpdateError({ reason: "Set BRAIN_TOOL_PREFIX or HOME to install Claude Code" }),
        ),
    }),
  );

  /**
   * An in-memory registry and install: `published` maps dist-tags and versions to exact versions,
   * `installed` starts as the current one.
   */
  static readonly layerTest = (
    published: Readonly<Record<string, string>>,
    installed: string | undefined,
  ) =>
    Layer.effect(
      ClaudeCode,
      Effect.gen(function* () {
        const current = yield* Ref.make(installed);

        return ClaudeCode.of({
          install: (requested) =>
            Effect.gen(function* () {
              if (!REQUESTED.test(requested))
                return yield* new UpdateError({
                  reason: "Give an exact version (X.Y.Z) or an npm dist-tag such as latest",
                });

              const version = published[requested];

              if (version === undefined)
                return yield* new UpdateError({
                  reason: `npm has no ${CLAUDE_CODE_PACKAGE}@${requested}`,
                });

              const previous = yield* Ref.getAndSet(current, version);

              return { version, previous };
            }),
        });
      }),
    );
}
