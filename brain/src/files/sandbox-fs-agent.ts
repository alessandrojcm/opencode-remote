import {
  Cause,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Stream,
  type Scope,
} from "effect";
import type * as PlatformError from "effect/PlatformError";
import { makeHandle, type ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import { SANDBOX_FILES_PROTOCOL_VERSION } from "@alessandrojcm/remote-opencode-fs-agent";
import brainPackage from "../../package.json" with { type: "json" };
import { SandboxTransports, shq } from "../routing/transport.ts";

export const FS_AGENT_NAME = "@alessandrojcm/remote-opencode-fs-agent";

/** The package's `bin` name; npm links it into `node_modules/.bin`. */
const FS_AGENT_BIN = "remote-opencode-fs-agent";

/** The exit code the launch line reserves for a failed install, before it `exec`s the agent. */
export const FS_AGENT_INSTALL_EXIT = 97;

/** What a Sandbox installs, and under which identity. */
export interface FsAgentPackage {
  /** The `npm install` argument: `name@version` from the registry, or an `npm pack` tarball. */
  readonly spec: string;
  /** The install identity: the package's exact npm version. */
  readonly version: string;
  /**
   * The absolute install root on the Sandbox. Defaults to
   * `~/.local/lib/remote-opencode/fs-agent`; tests that share one disk set their own.
   */
  readonly root?: string | undefined;
}

const pinnedVersion = brainPackage.dependencies[FS_AGENT_NAME].replace(/^workspace:/, "");

/** The registry package at the Brain's exact pin. */
export const pinnedFsAgent: FsAgentPackage = {
  spec: `${FS_AGENT_NAME}@${pinnedVersion}`,
  version: pinnedVersion,
};

/** The pinned fs agent could not be installed on a Sandbox. */
export class FsAgentInstallError extends Schema.TaggedError<FsAgentInstallError>()(
  "FsAgentInstallError",
  { sandbox: Schema.String, version: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `fs agent ${this.version} could not be installed on ${this.sandbox}: ${this.detail}`;
  }
}

/** The installed fs agent did not start, or reported a protocol this Brain does not speak. */
export class FsAgentLaunchError extends Schema.TaggedError<FsAgentLaunchError>()(
  "FsAgentLaunchError",
  { sandbox: Schema.String, version: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `fs agent ${this.version} did not start on ${this.sandbox}: ${this.detail}`;
  }
}

/** The agent's first stderr line (see the fs agent's `cli.ts`). */
const StartupReport = Schema.fromJsonString(Schema.Struct({ protocolVersion: Schema.Number }));

const decodeStartup = Schema.decodeUnknownOption(StartupReport);

/** Lines kept from before the startup report, for error details. */
const KEPT_LINES = 40;

/** The install root as a shell word. */
const installRoot = (pkg: FsAgentPackage) =>
  pkg.root === undefined ? '"$HOME"/.local/lib/remote-opencode/fs-agent' : shq(pkg.root);

/**
 * Shell lines that print the version of the agent installed for `pkg` (the installed package's
 * own `package.json`), or exit 3 when no complete install is there. Needs `node` on PATH.
 */
export function fsAgentVersionLines(pkg: FsAgentPackage) {
  return [
    `d=${installRoot(pkg)}/${shq(pkg.version)}`,
    `[ -f "$d"/node_modules/.bin/${FS_AGENT_BIN} ] || { echo "no fs agent install in $d" >&2; exit 3; }`,
    `node -p 'require(process.argv[1]).version' "$d"/node_modules/${FS_AGENT_NAME}/package.json`,
  ].join("\n");
}

/**
 * Shell lines that leave `$a` pointing at a complete install of `pkg`, or exit with
 * `FS_AGENT_INSTALL_EXIT`. npm installs into a temporary directory that is renamed into place,
 * so the version directory only ever holds a complete install. When another installer renamed
 * first, `mv` nests this copy inside theirs; it is removed and theirs is used.
 */
export function fsAgentInstallLines(pkg: FsAgentPackage) {
  return [
    `r=${installRoot(pkg)}`,
    `d="$r"/${shq(pkg.version)}`,
    `a="$d"/node_modules/.bin/${FS_AGENT_BIN}`,
    `if [ ! -f "$a" ]; then`,
    `  mkdir -p "$r" && t=$(mktemp -d "$r"/.install.XXXXXX) || exit ${FS_AGENT_INSTALL_EXIT}`,
    `  if npm install --prefix "$t" --ignore-scripts --no-audit --no-fund --no-package-lock --no-update-notifier --loglevel=error ${shq(pkg.spec)} >&2 && [ -f "$t"/node_modules/.bin/${FS_AGENT_BIN} ]; then mv "$t" "$d" 2>/dev/null; fi`,
    `  rm -rf "$t" "$d/\${t##*/}"`,
    `  [ -f "$a" ] || { echo "no complete install in $d" >&2; exit ${FS_AGENT_INSTALL_EXIT}; }`,
    `fi`,
  ].join("\n");
}

/**
 * Splits an agent's stderr at its startup report: `report` waits for the reported protocol (none
 * if stderr ends first), `before` holds the install's last lines, and `after` streams the agent's
 * own. Reads in a fiber bound to the scope.
 */
const splitAtStartup = Effect.fn("SandboxFsAgent.splitAtStartup")(function* (
  stderr: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
) {
  const encoder = new TextEncoder();
  const report = yield* Deferred.make<Option.Option<number>>();
  const before = yield* Ref.make<readonly string[]>([]);
  const after = yield* Queue.unbounded<Uint8Array, Cause.Done>();

  const onLine = (line: string) =>
    Effect.gen(function* () {
      if (yield* Deferred.isDone(report))
        return yield* Queue.offer(after, encoder.encode(`${line}\n`));

      const startup = decodeStartup(line);

      if (Option.isSome(startup))
        return yield* Deferred.succeed(report, Option.some(startup.value.protocolVersion));

      yield* Ref.update(before, (lines) => [...lines, line].slice(-KEPT_LINES));
    });

  yield* stderr.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach(onLine),
    Effect.ignore,
    Effect.ensuring(Effect.andThen(Deferred.succeed(report, Option.none()), Queue.end(after))),
    Effect.forkScoped,
  );

  return {
    report: Deferred.await(report),
    before: Ref.get(before),
    after: Stream.fromQueue(after),
  };
});

export interface SandboxFsAgentInterface {
  /** Base setup and Reset: installs the pinned agent unless present. Idempotent and atomic. */
  readonly install: (sandbox: string) => Effect.Effect<void, FsAgentInstallError>;
  /**
   * Installs the agent if missing, starts it with `stdin`, and waits for its startup report.
   * The handle's stdout is the agent's RPC stream; its stderr carries the lines after the report.
   * Bound to the scope.
   */
  readonly launch: (
    sandbox: string,
    options: { readonly stdin: Stream.Stream<Uint8Array> },
  ) => Effect.Effect<ChildProcessHandle, FsAgentInstallError | FsAgentLaunchError, Scope.Scope>;
}

/** The pinned fs agent on each Sandbox: installed from npm on the Sandbox, never uploaded. */
export class SandboxFsAgent extends Context.Service<SandboxFsAgent, SandboxFsAgentInterface>()(
  "@remote-opencode/SandboxFsAgent",
) {
  /** `pkg`: `pinnedFsAgent` in production, an `npm pack` tarball in tests and dev. */
  static readonly layer = (pkg: FsAgentPackage) =>
    Layer.effect(
      SandboxFsAgent,
      Effect.gen(function* () {
        const transports = yield* SandboxTransports;
        const script = fsAgentInstallLines(pkg);
        const { version } = pkg;

        const install = Effect.fn("SandboxFsAgent.install")(
          function* (sandbox: string) {
            const handle = yield* transports(sandbox).run(script, {
              stdin: "ignore",
              stdout: "ignore",
            });

            const [stderr, exitCode] = yield* Effect.all(
              [Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
              { concurrency: 2 },
            );

            if (Number(exitCode) !== 0)
              return yield* new FsAgentInstallError({
                sandbox,
                version,
                detail: stderr.trim() || `exit code ${Number(exitCode)}`,
              });
          },
          Effect.scoped,
          (effect, sandbox) =>
            Effect.catchTag(effect, "PlatformError", (error) =>
              Effect.fail(new FsAgentInstallError({ sandbox, version, detail: error.message })),
            ),
        );

        const launch = Effect.fn("SandboxFsAgent.launch")(
          function* (sandbox: string, options: { readonly stdin: Stream.Stream<Uint8Array> }) {
            const handle = yield* transports(sandbox).run(`${script}\nexec node "$a"`, {
              stdin: options.stdin,
            });

            const stderr = yield* splitAtStartup(handle.stderr);
            const reported = yield* stderr.report;
            const output = (yield* stderr.before).join("\n").trim();

            if (Option.isNone(reported)) {
              const exitCode = Number(yield* handle.exitCode);

              if (exitCode === FS_AGENT_INSTALL_EXIT)
                return yield* new FsAgentInstallError({
                  sandbox,
                  version,
                  detail: output || `exit code ${exitCode}`,
                });

              return yield* new FsAgentLaunchError({
                sandbox,
                version,
                detail: `exited with code ${exitCode} before reporting its protocol${output ? `: ${output}` : ""}`,
              });
            }

            if (reported.value !== SANDBOX_FILES_PROTOCOL_VERSION)
              return yield* new FsAgentLaunchError({
                sandbox,
                version,
                detail: `reported protocol ${reported.value}; this Brain speaks ${SANDBOX_FILES_PROTOCOL_VERSION}`,
              });

            return makeHandle({
              ...handle,
              stderr: stderr.after,
              all: Stream.merge(handle.stdout, stderr.after),
            });
          },
          (effect, sandbox) =>
            Effect.catchTag(effect, "PlatformError", (error) =>
              Effect.fail(new FsAgentLaunchError({ sandbox, version, detail: error.message })),
            ),
        );

        return SandboxFsAgent.of({ install, launch });
      }),
    );
}
