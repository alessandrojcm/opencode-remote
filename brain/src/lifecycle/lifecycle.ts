import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  LifecycleStage,
  type BlueprintSummary,
  type ProjectStatus,
  type ScriptResult,
} from "@remote-opencode/contracts";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
  type Types,
} from "effect";
import { parse as parseToml } from "smol-toml";
import { ConfigRepos } from "../config-repos/config-repos.ts";
import { SandboxFileBackend } from "../files/sandbox-files.ts";
import { TaskHolds } from "../holds/task-holds.ts";
import { SandboxRouter, type Route } from "../routing/router.ts";
import { SandboxTransports, shq } from "../routing/transport.ts";
import { SandboxBaseSetup } from "./base-setup.ts";
import {
  describeIssue,
  resolveInputs,
  setupVersion,
  type BlueprintIssue,
  type ProjectSetup,
} from "./blueprint.ts";
import { Blueprints, type BlueprintEntry } from "./blueprints.ts";
import { GitHubRepositories, type GitHubRepository } from "./github.ts";
import { ProjectStore, type CapturedSetup, type ProjectRecord } from "./project-store.ts";
import { SandboxProvisioner, type PreparedTemplate } from "./provisioner.ts";

/** A lifecycle request was refused. Credential-safe; `issues` locate validation errors. */
export class LifecycleError extends Schema.TaggedError<LifecycleError>()("LifecycleError", {
  reason: Schema.String,
  issues: Schema.Array(Schema.Struct({ field: Schema.String, message: Schema.String })),
}) {
  override get message() {
    return this.reason;
  }
}

/** A fatal build stage: no usable Project. Internal to the build. */
class StageFailed extends Schema.TaggedError<StageFailed>()("StageFailed", {
  stage: LifecycleStage,
  reason: Schema.String,
}) {}

/**
 * The parts of a Project's `fnox.toml` its status reads: table keys. Values stay unknown and
 * never leave the decode, because development values may be plaintext.
 */
const FnoxConfig = Schema.Struct({
  secrets: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  profiles: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({ secrets: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
    ),
  ),
});

export interface CreateProject extends ProjectSetup {
  /** Credential-free `https://github.com/<owner>/<repo>`. */
  readonly repository: string;
  /** Explicit Secrets Connector admission for this Project's Sandbox (a Sprite label). */
  readonly secretsConnector?: boolean | undefined;
}

/** What `awaitRoute` saw: the Project is routed, or its create is still running. */
export type RouteWait = "routed" | "building";

/**
 * The setup of a Project created without one (a picked repository): Blueprint `base` and a
 * best-effort mise attempt. Not every repository uses mise, so either command may fail and the
 * script still succeeds; nothing is repository-specific, and the agent installs anything else
 * from a Session.
 */
export const DEFAULT_PROJECT_SETUP: ProjectSetup = {
  blueprint: "base",
  inputs: {},
  script: "mise trust --yes || true\nmise install || true\n",
};

/** The fnox profile base setup leaves active: development, until a shell selects another. */
export const DEFAULT_FNOX_PROFILE = "default";

export interface FnoxStatus {
  readonly configured: boolean;
  readonly profile: string;
  readonly profiles: readonly string[];
  readonly requirements: readonly { readonly name: string; readonly declared: boolean }[];
}

export interface ProjectLifecycleInterface {
  readonly blueprints: Effect.Effect<readonly BlueprintSummary[], LifecycleError>;
  /** The repositories a Project can be created from: public, and not a Config repo. */
  readonly repositories: Effect.Effect<readonly GitHubRepository[], LifecycleError>;
  /**
   * Validates before any Sprite exists, records the Project with one captured definition/setup
   * snapshot, then builds in the background. Poll `status`.
   */
  readonly create: (
    input: CreateProject,
  ) => Effect.Effect<{ readonly project: string; readonly operation: string }, LifecycleError>;
  /** Saves the desired setup. Executes nothing, mutates no Sandbox and never Resets. */
  readonly editSetup: (
    project: string,
    setup: ProjectSetup,
  ) => Effect.Effect<
    { readonly revision: number; readonly outOfDate: boolean | null },
    LifecycleError
  >;
  readonly projects: Effect.Effect<readonly ProjectStatus[]>;
  readonly status: (project: string) => Effect.Effect<ProjectStatus, LifecycleError>;
  /** Interrupts a running build. Its resources stay recorded; nothing is destroyed. */
  readonly cancel: (project: string) => Effect.Effect<void, LifecycleError>;
  /** fnox declaration status of the Project's own `fnox.toml`: names, never values. */
  readonly fnoxStatus: (project: string) => Effect.Effect<FnoxStatus, LifecycleError>;
  /** Waits until the Project's build (if any) has settled, scripts included. */
  readonly awaitBuild: (project: string) => Effect.Effect<void>;
  /**
   * Waits at most `timeout` for the Project to be routed: `routed` as soon as its Sandbox is
   * available (its scripts may still be running, or may have failed), `building` when its create
   * is still running at the limit. Fails with the create's error when it ended without a route,
   * and for an unknown Project. Any number of callers may wait on one create.
   */
  readonly awaitRoute: (
    project: string,
    timeout: Duration.Input,
  ) => Effect.Effect<RouteWait, LifecycleError>;
  /**
   * Drops a Project whose create ended without a route, destroying every Sprite it recorded, so
   * its repository can be created again. Refuses a running create and a routed Project: removal
   * is the User's alone (ticket 38), so Brain plugins do not get this.
   */
  readonly discard: (project: string) => Effect.Effect<void, LifecycleError>;
  /** Builds the Sandbox template's current checkpoint unless it exists; the deploy calls it. */
  readonly prepareTemplate: Effect.Effect<PreparedTemplate, LifecycleError>;
}

export interface LifecycleOptions {
  /** Where Working copies live on Sandboxes: `<root>/<owner>/<repo>` (`/projects`). */
  readonly projectsRoot: string;
  /** How long one Blueprint or Project script may run (30 minutes). */
  readonly scriptTimeout?: Duration.Input | undefined;
  /** How long a clone may take (30 minutes). */
  readonly cloneTimeout?: Duration.Input | undefined;
  /**
   * New Sandboxes' name prefix (`sbx-`), inside the Brain token's. Live suites use their own,
   * with a child token scoped to it.
   */
  readonly sandboxPrefix?: string | undefined;
}

const GITHUB_REPOSITORY =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*?)(?:\.git)?\/?$/;

/** The owner and name of a credential-free GitHub HTTPS URL, or undefined. */
export function githubRepository(url: string) {
  const match = GITHUB_REPOSITORY.exec(url);

  if (!match?.[1] || !match[2]) return undefined;

  return { owner: match[1], name: match[2], url: `https://github.com/${match[1]}/${match[2]}` };
}

const sameRepository = (a: string, b: string) =>
  a.replace(/(\.git)?\/?$/, "").toLowerCase() === b.replace(/(\.git)?\/?$/, "").toLowerCase();

/** The routes of every available Project, for the Brain to load before its seams start. */
export function projectRoutes(records: readonly ProjectRecord[]): readonly Route[] {
  return records.flatMap((record) =>
    record.sandbox?.available ? [{ prefix: record.directory, sandbox: record.sandbox.name }] : [],
  );
}

const refused = (reason: string, issues: readonly BlueprintIssue[] = []) =>
  new LifecycleError({ reason, issues: [...issues] });

/**
 * Where a Project's create stands for `awaitRoute`: routed once its Sandbox is available, however
 * its scripts end; building while its create runs; otherwise the create's error.
 */
function routeState(project: string, records: readonly ProjectRecord[]) {
  const record = records.find((each) => each.id === project);

  if (!record) return refused(`No Project ${project}`);

  if (record.sandbox?.available) return "routed" satisfies RouteWait;

  if (record.operation?.state === "running") return "building" satisfies RouteWait;

  return refused(record.operation?.error ?? `Project ${project} has no routed Sandbox`);
}

/** The record without resource `name`, which turned out not to be the Project's. */
function withoutResource(record: ProjectRecord, name: string): ProjectRecord {
  return { ...record, resources: record.resources.filter((resource) => resource.name !== name) };
}

const STAGE_REASONS: Partial<Record<LifecycleStage, string>> = {
  sandbox: "creating the Sandbox",
  transport: "connecting to the Sandbox",
  base: "base setup",
  checkout: "checkout",
  route: "routing",
};

/** The Brain-owned Project lifecycle: creation and Blueprint builds (ticket 37). */
export class ProjectLifecycle extends Context.Service<
  ProjectLifecycle,
  ProjectLifecycleInterface
>()("@remote-opencode/ProjectLifecycle") {
  static readonly layer = (options: LifecycleOptions) =>
    Layer.effect(
      ProjectLifecycle,
      Effect.gen(function* () {
        const store = yield* ProjectStore;
        const catalog = yield* Blueprints;
        const provisioner = yield* SandboxProvisioner;
        const baseSetup = yield* SandboxBaseSetup;
        const transports = yield* SandboxTransports;
        const router = yield* SandboxRouter;
        const holds = yield* TaskHolds;
        const github = yield* GitHubRepositories;
        const files = yield* SandboxFileBackend;
        const configRepos = yield* ConfigRepos;
        const scriptTimeout = options.scriptTimeout ?? "30 minutes";
        const cloneTimeout = options.cloneTimeout ?? "30 minutes";

        // A build the previous process did not finish is reported, never replayed: its scripts
        // may have had side effects, and its Sprite stays recorded for inspection.
        const startedAt = yield* Clock.currentTimeMillis;
        const loaded = yield* store.load;

        const recovered = loaded.map((record): ProjectRecord =>
          record.operation?.state === "running"
            ? {
                ...record,
                operation: {
                  ...record.operation,
                  state: "interrupted",
                  finishedAt: startedAt,
                  error: `The Brain stopped during the ${record.operation.stage} stage; nothing was replayed`,
                },
              }
            : record,
        );

        if (recovered.some((record, index) => record !== loaded[index]))
          yield* store.save(recovered);

        const state = yield* SubscriptionRef.make<readonly ProjectRecord[]>(recovered);
        const builds = yield* FiberMap.make<string, void>();
        const cancelling = yield* Ref.make<ReadonlySet<string>>(new Set());

        const applied = (
          records: readonly ProjectRecord[],
          id: string,
          change: (record: ProjectRecord) => ProjectRecord,
        ) => records.map((record) => (record.id === id ? change(record) : record));

        /** Applies `change` to one record once every record is saved; a failed write changes nothing. */
        const update = (id: string, change: (record: ProjectRecord) => ProjectRecord) =>
          SubscriptionRef.updateEffect(state, (records) => {
            const next = applied(records, id, change);

            return store.save(next).pipe(Effect.as(next));
          });

        /**
         * As `update`, but a failed write is logged and still changes the record in memory, so a
         * build's end is visible. The file keeps `running`, which the next boot reports as
         * interrupted.
         */
        const settle = (id: string, change: (record: ProjectRecord) => ProjectRecord) =>
          update(id, change).pipe(
            Effect.catchTag("ProjectStoreError", (error) =>
              Effect.logError("Project records could not be saved", { error: error.message }).pipe(
                Effect.andThen(
                  SubscriptionRef.update(state, (records) => applied(records, id, change)),
                ),
              ),
            ),
          );

        const find = (project: string) =>
          SubscriptionRef.get(state).pipe(
            Effect.flatMap((records) => {
              const record = records.find((each) => each.id === project);

              return record
                ? Effect.succeed(record)
                : Effect.fail(refused(`No Project ${project}`));
            }),
          );

        const entry = (id: string) =>
          catalog.get(id).pipe(Effect.mapError((error) => refused(error.reason)));

        /** A desired setup's validation: the Blueprint, its inputs and the script's syntax. */
        const validate = Effect.fn("ProjectLifecycle.validate")(function* (setup: ProjectSetup) {
          const found = yield* entry(setup.blueprint);

          if ("issues" in found)
            return yield* refused(`Blueprint ${setup.blueprint} is not usable`, found.issues);

          const inputs = resolveInputs(found.blueprint, setup.inputs);

          const syntax = yield* catalog
            .checkScript("script", setup.script)
            .pipe(Effect.mapError((error) => refused(error.reason)));

          const issues = [...(inputs.ok ? [] : inputs.issues), ...syntax];

          if (!inputs.ok || issues.length > 0)
            return yield* refused("The Project setup is invalid", issues);

          return { blueprint: found.blueprint, version: found.version, inputs: inputs.value };
        });

        /** Runs one user script; its exit is a result, never a fatal failure. */
        const runScript = Effect.fn("ProjectLifecycle.runScript")(function* (
          stage: LifecycleStage,
          sandbox: string,
          cwd: string,
          script: string,
          inputs: Readonly<Record<string, string>>,
          version: string,
        ) {
          const started = yield* Clock.currentTimeMillis;
          const env = Object.entries(inputs).map(([name, value]) => `BP_${name}=${shq(value)}`);

          // Output is discarded: a Project script can print Secrets (docs/blueprints.md §4).
          const code = yield* Effect.scoped(
            transports(sandbox)
              .run(`cd -- ${cwd} && exec env ${[...env, "bash", "-s"].join(" ")}`, {
                stdin: Stream.make(new TextEncoder().encode(script)),
                stdout: "ignore",
                stderr: "ignore",
              })
              .pipe(Effect.flatMap((child) => child.exitCode)),
          ).pipe(
            Effect.timeoutOption(scriptTimeout),
            Effect.catchTag("PlatformError", () =>
              Effect.fail(
                new StageFailed({ stage, reason: "The Sandbox could not run the script" }),
              ),
            ),
          );

          const finished = yield* Clock.currentTimeMillis;
          const times = { attempted: version, startedAt: started, finishedAt: finished };

          if (Option.isNone(code)) return { ...times, outcome: "timed-out" } satisfies ScriptResult;

          const exitCode = Number(code.value);

          return exitCode === 0
            ? ({
                ...times,
                outcome: "succeeded",
                exitCode,
                successful: version,
              } satisfies ScriptResult)
            : ({ ...times, outcome: "failed", exitCode } satisfies ScriptResult);
        });

        /** A command to completion on the Sandbox: exit code and the last stderr line. */
        const command = (sandbox: string, line: string, timeout: Duration.Input) =>
          Effect.scoped(
            Effect.gen(function* () {
              const child = yield* transports(sandbox).run(line, {
                stdin: "ignore",
                stdout: "ignore",
              });

              const [code, stderr] = yield* Effect.all(
                [child.exitCode, Stream.mkString(Stream.decodeText(child.stderr))],
                { concurrency: 2 },
              );

              return {
                code: Number(code),
                detail: stderr.trim().split("\n").at(-1)?.slice(0, 300) ?? "",
              };
            }),
          ).pipe(Effect.timeoutOption(timeout));

        const build = Effect.fn("ProjectLifecycle.build")(function* (
          id: string,
          sandbox: string,
          snapshot: CapturedSetup,
        ) {
          const record = yield* find(id);
          const operation = record.operation?.id ?? id;

          const fail = (stage: LifecycleStage, reason: string) =>
            new StageFailed({ stage, reason });

          const stage = (next: LifecycleStage) =>
            update(id, (each) =>
              each.operation ? { ...each, operation: { ...each.operation, stage: next } } : each,
            );

          yield* holds.scoped(
            { kind: "lifecycle", id: operation },
            { for: "10 minutes", purpose: `Building ${record.repository}` },
          );

          yield* stage("sandbox");
          // Recorded before the call: an unanswered create may still have made the Sprite.
          yield* update(id, (each) => ({
            ...each,
            resources: [...each.resources, { kind: "sprite", name: sandbox, state: "requested" }],
          }));
          yield* provisioner.create(sandbox).pipe(
            // Confirmed not ours: it existed before this create, so it leaves the record, and
            // nothing (a reopen's `discard` included) may ever destroy it as this Project's.
            Effect.catchTag("SandboxExists", (error) =>
              update(id, (each) => withoutResource(each, sandbox)).pipe(
                Effect.andThen(Effect.fail(fail("sandbox", error.message))),
              ),
            ),
            Effect.catchTag("ProvisionError", (error) =>
              Effect.fail(fail("sandbox", error.reason)),
            ),
          );
          yield* update(id, (each) => ({
            ...each,
            resources: each.resources.map((resource) =>
              resource.name === sandbox ? { ...resource, state: "created" as const } : resource,
            ),
            sandbox: { name: sandbox, generation: 1, available: false },
          }));

          yield* stage("transport");
          yield* provisioner
            .connect(sandbox)
            .pipe(Effect.mapError((error) => fail("transport", error.reason)));

          const probe = yield* command(sandbox, "true", "2 minutes").pipe(
            Effect.catchTag("PlatformError", () => Effect.succeedNone),
          );

          if (Option.isNone(probe) || probe.value.code !== 0)
            return yield* fail("transport", "The Sandbox is unreachable through its transport");

          yield* stage("base");
          yield* baseSetup
            .apply(sandbox)
            .pipe(Effect.mapError((error) => fail("base", error.reason)));

          yield* stage("checkout");
          const parent = path.posix.dirname(record.directory);

          const clone = yield* command(
            sandbox,
            [
              `dir=${shq(record.directory)}`,
              '[ ! -e "$dir" ] || { echo "the Working copy destination already exists" >&2; exit 3; }',
              `mkdir -p -- ${shq(parent)} 2>/dev/null || sudo install -d -o "$(id -un)" -g "$(id -gn)" -- ${shq(parent)} || exit 4`,
              `GIT_TERMINAL_PROMPT=0 exec git clone --quiet -- ${shq(record.repository)} "$dir"`,
            ].join("\n"),
            cloneTimeout,
          ).pipe(
            Effect.catchTag("PlatformError", () =>
              Effect.fail(fail("checkout", "The Sandbox could not run the clone")),
            ),
          );

          if (Option.isNone(clone)) return yield* fail("checkout", "The clone timed out");

          if (clone.value.code !== 0)
            return yield* fail(
              "checkout",
              `The repository could not be cloned (exit ${clone.value.code})${clone.value.detail ? `: ${clone.value.detail}` : ""}`,
            );

          // From here the Project can be opened: Sessions may start while the scripts below run,
          // still under this build's hold and cancellable (docs/blueprints.md §3).
          yield* stage("route");
          yield* router
            .add({ prefix: record.directory, sandbox })
            .pipe(Effect.mapError((error) => fail("route", error.reason)));
          yield* update(id, (each) => ({
            ...each,
            sandbox: { name: sandbox, generation: 1, available: true },
          }));

          // Without Project Secrets, from the home directory; a failure is a warning, not fatal.
          yield* stage("blueprint");

          const install = yield* runScript(
            "blueprint",
            sandbox,
            '"$HOME"',
            snapshot.install,
            snapshot.inputs,
            snapshot.blueprintVersion,
          );

          yield* update(id, (each) => ({ ...each, scripts: { ...each.scripts, install } }));

          yield* stage("setup");

          const setup = yield* runScript(
            "setup",
            sandbox,
            shq(record.directory),
            snapshot.script,
            snapshot.inputs,
            snapshot.setupVersion,
          );

          const finished = yield* Clock.currentTimeMillis;

          yield* update(id, (each) => ({
            ...each,
            scripts: { ...each.scripts, setup },
            operation: each.operation
              ? { ...each.operation, state: "succeeded", finishedAt: finished }
              : null,
          }));
        });

        /** The build, settling its operation however it ends. */
        const settled = (id: string, sandbox: string, snapshot: CapturedSetup) => {
          const finish = (
            change: (
              operation: NonNullable<ProjectRecord["operation"]>,
            ) => ProjectRecord["operation"],
          ) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((finished) =>
                settle(id, (each) =>
                  each.operation?.state === "running"
                    ? { ...each, operation: change({ ...each.operation, finishedAt: finished }) }
                    : each,
                ),
              ),
            );

          return build(id, sandbox, snapshot).pipe(
            Effect.scoped,
            Effect.catchTag("ProjectStoreError", () =>
              finish((operation) => ({
                ...operation,
                state: "failed",
                error: "The Project record could not be saved; the build stopped",
              })),
            ),
            Effect.catchTag("StageFailed", (error) =>
              finish((operation) => ({
                ...operation,
                state: "failed",
                error: STAGE_REASONS[error.stage]
                  ? `Failed during ${STAGE_REASONS[error.stage]}: ${error.reason}`
                  : error.reason,
              })),
            ),
            Effect.catchCause((cause) =>
              Effect.logError("Project build failed unexpectedly", { project: id, cause }).pipe(
                Effect.andThen(
                  finish((operation) => ({
                    ...operation,
                    state: "failed",
                    error: "The build failed unexpectedly; see the Brain log",
                  })),
                ),
              ),
            ),
            Effect.onInterrupt(() =>
              Ref.get(cancelling).pipe(
                Effect.flatMap((ids) =>
                  finish((operation) =>
                    ids.has(id)
                      ? {
                          ...operation,
                          state: "cancelled",
                          error: `Cancelled during the ${operation.stage} stage`,
                        }
                      : {
                          ...operation,
                          state: "interrupted",
                          error: `The Brain stopped during the ${operation.stage} stage; nothing was replayed`,
                        },
                  ),
                ),
              ),
            ),
          );
        };

        const statusOf = Effect.fn("ProjectLifecycle.statusOf")(function* (record: ProjectRecord) {
          const desired = yield* catalog.get(record.setup.blueprint).pipe(Effect.option);
          const desiredSetup = setupVersion(record.setup);

          const version =
            Option.isSome(desired) && "version" in desired.value
              ? desired.value.version
              : undefined;

          const configurationError = Option.isNone(desired)
            ? "Blueprints could not be read"
            : "issues" in desired.value
              ? `Blueprint ${record.setup.blueprint}: ${desired.value.issues.map(describeIssue).join("; ")}`
              : undefined;

          const active = record.sandbox?.available === true && record.captured !== null;

          const outOfDate =
            !active || version === undefined || !record.captured
              ? null
              : record.captured.blueprintVersion !== version ||
                record.captured.setupVersion !== desiredSetup;

          const warnings: string[] = [];

          for (const [label, result] of [
            ["Blueprint installation", record.scripts.install],
            ["Project setup", record.scripts.setup],
          ] as const) {
            if (result?.outcome === "failed")
              warnings.push(
                `${label} failed (exit ${result.exitCode}); the Sandbox is available for repair`,
              );
            else if (result?.outcome === "timed-out")
              warnings.push(`${label} timed out; the Sandbox is available for repair`);
          }

          if (record.operation?.state !== "running")
            for (const resource of record.resources)
              if (resource.state === "requested")
                warnings.push(`Sprite ${resource.name} may exist: its creation was not confirmed`);

          if (outOfDate) warnings.push("The Blueprint or Project setup changed; Reset to rebuild");

          // Absent keys stay absent: RPC outputs must be JSON values.
          const desiredStatus: Types.Mutable<ProjectStatus["desired"]> = {
            blueprint: record.setup.blueprint,
            setupVersion: desiredSetup,
            revision: record.setup.revision,
            inputs: record.setup.inputs,
            script: record.setup.script,
          };

          if (version !== undefined) desiredStatus.blueprintVersion = version;

          const status: Types.Mutable<ProjectStatus> = {
            project: record.id,
            repository: record.repository,
            directory: record.directory,
            desired: desiredStatus,
            captured: record.captured
              ? {
                  blueprint: record.captured.blueprint,
                  blueprintVersion: record.captured.blueprintVersion,
                  setupVersion: record.captured.setupVersion,
                  revision: record.captured.revision,
                }
              : null,
            sandbox: record.sandbox,
            scripts: record.scripts,
            warnings,
            operation: record.operation,
            resources: record.resources,
            outOfDate,
            secretsConnector: record.secretsConnector,
          };

          if (configurationError !== undefined) status.configurationError = configurationError;

          return status;
        });

        const configRepoOrigins = Effect.forEach(["skills", "opencode"] as const, (kind) =>
          configRepos.origin(kind).pipe(Effect.orElseSucceed(() => undefined)),
        );

        return ProjectLifecycle.of({
          blueprints: Effect.gen(function* () {
            const entries = yield* catalog.list.pipe(
              Effect.mapError((error) => refused(error.reason)),
            );

            const records = yield* SubscriptionRef.get(state);

            return entries.map((each: BlueprintEntry): BlueprintSummary => {
              const projects = records
                .filter(
                  (record) =>
                    record.setup.blueprint === each.id || record.captured?.blueprint === each.id,
                )
                .map((record) => record.id);

              if ("issues" in each)
                return { id: each.id, inputs: [], secrets: [], issues: [...each.issues], projects };

              const { blueprint } = each;

              // Absent keys stay absent: RPC outputs must be JSON values.
              const summary: Types.Mutable<BlueprintSummary> = {
                id: each.id,
                name: blueprint.name,
                version: each.version,
                inputs: blueprint.inputs.map((input) => ({ ...input })),
                secrets: [...blueprint.secrets],
                issues: [],
                projects,
              };

              if (blueprint.description !== undefined) summary.description = blueprint.description;

              return summary;
            });
          }),
          // Sandboxes cannot clone private repositories yet, and Config repos never get one.
          repositories: Effect.all([github.list, configRepoOrigins]).pipe(
            Effect.map(([repositories, origins]) =>
              repositories.filter(
                (repository) =>
                  !repository.private &&
                  !origins.some(
                    (origin) => origin !== undefined && sameRepository(origin, repository.url),
                  ),
              ),
            ),
            Effect.mapError((error) => refused(error.reason)),
          ),
          create: Effect.fn("ProjectLifecycle.create")(function* (input: CreateProject) {
            const repository = githubRepository(input.repository);

            if (!repository)
              return yield* refused("The repository must be a credential-free GitHub HTTPS URL");

            const origins = yield* configRepoOrigins;

            if (
              origins.some(
                (origin) => origin !== undefined && sameRepository(origin, repository.url),
              )
            )
              return yield* refused("Config repos are Brain checkouts and never get a Sandbox");

            const setup: ProjectSetup = {
              blueprint: input.blueprint,
              inputs: input.inputs,
              script: input.script,
            };

            const valid = yield* validate(setup);

            const directory = path.posix.join(
              options.projectsRoot,
              repository.owner,
              repository.name,
            );

            if ((yield* router.sandboxFor(directory)) !== undefined)
              return yield* refused(`${directory} is already routed to a Sandbox`);

            const id = `p-${randomUUID().slice(0, 8)}`;
            const operation = randomUUID();
            const created = yield* Clock.currentTimeMillis;

            const slug = repository.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, 30)
              .replace(/-+$/g, "");

            const sandbox = `${options.sandboxPrefix ?? "sbx-"}${slug || "project"}-${randomUUID().slice(0, 6)}`;

            const snapshot: CapturedSetup = {
              blueprint: setup.blueprint,
              blueprintVersion: valid.version,
              setupVersion: setupVersion(setup),
              revision: 1,
              install: valid.blueprint.install,
              inputs: valid.inputs,
              script: setup.script,
            };

            const record: ProjectRecord = {
              id,
              repository: repository.url,
              directory,
              createdAt: created,
              setup: { revision: 1, ...setup },
              secretsConnector: input.secretsConnector === true,
              sandbox: null,
              captured: snapshot,
              scripts: { install: null, setup: null },
              operation: {
                id: operation,
                kind: "create",
                state: "running",
                stage: "admission",
                startedAt: created,
              },
              resources: [],
            };

            // Admission is atomic and durable: no Sprite is made for a record that was not saved.
            yield* SubscriptionRef.updateEffect(state, (records) => {
              if (records.some((each) => sameRepository(each.repository, repository.url)))
                return Effect.fail(refused(`${repository.url} is already a Project`));

              if (records.some((each) => each.directory === directory))
                return Effect.fail(refused(`${directory} already belongs to a Project`));

              const next = [...records, record];

              return store.save(next).pipe(
                Effect.mapError(() => refused("The Project could not be recorded")),
                Effect.as(next),
              );
            });

            yield* FiberMap.run(builds, id, settled(id, sandbox, snapshot));

            return { project: id, operation };
          }),
          editSetup: Effect.fn("ProjectLifecycle.editSetup")(function* (
            project: string,
            setup: ProjectSetup,
          ) {
            const record = yield* find(project);

            yield* validate(setup);

            const unchanged = setupVersion(setup) === setupVersion(record.setup);
            const revision = unchanged ? record.setup.revision : record.setup.revision + 1;

            if (!unchanged)
              yield* update(project, (each) => ({ ...each, setup: { revision, ...setup } })).pipe(
                Effect.mapError(() => refused("The Project setup could not be saved")),
              );

            const status = yield* statusOf(yield* find(project));

            return { revision, outOfDate: status.outOfDate };
          }),
          projects: SubscriptionRef.get(state).pipe(
            Effect.flatMap((records) => Effect.forEach(records, statusOf)),
          ),
          status: (project) => find(project).pipe(Effect.flatMap(statusOf)),
          cancel: Effect.fn("ProjectLifecycle.cancel")(function* (project: string) {
            const record = yield* find(project);

            if (record.operation?.state !== "running" || !(yield* FiberMap.has(builds, project)))
              return yield* refused("No build is running for this Project");

            yield* Ref.update(cancelling, (ids) => new Set([...ids, project]));
            yield* FiberMap.remove(builds, project);
          }),
          fnoxStatus: Effect.fn("ProjectLifecycle.fnoxStatus")(function* (project: string) {
            const record = yield* find(project);

            if (!record.sandbox?.available)
              return yield* refused("The Project's Sandbox is not available");

            const desired = yield* entry(record.setup.blueprint);
            const names = "blueprint" in desired ? desired.blueprint.secrets : [];
            const fs = files(record.sandbox.name);
            const file = path.posix.join(record.directory, "fnox.toml");

            if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))))
              return {
                configured: false,
                profile: DEFAULT_FNOX_PROFILE,
                profiles: [],
                requirements: names.map((name) => ({ name, declared: false })),
              };

            const text = yield* fs
              .readFileString(file)
              .pipe(Effect.mapError(() => refused("The Project's fnox.toml could not be read")));

            // Only table keys leave this function: development values may be plaintext.
            const parsed = yield* Effect.try({
              try: () => parseToml(text),
              catch: () => refused("The Project's fnox.toml could not be parsed"),
            });

            const config = yield* Schema.decodeUnknownEffect(FnoxConfig)(parsed).pipe(
              Effect.mapError(() => refused("The Project's fnox.toml has an unexpected shape")),
            );

            const profiles = Object.entries(config.profiles ?? {});

            const declared = new Set([
              ...Object.keys(config.secrets ?? {}),
              ...profiles.flatMap(([, profile]) => Object.keys(profile.secrets ?? {})),
            ]);

            const profileNames = profiles.map(([name]) => name);

            return {
              configured: true,
              profile: DEFAULT_FNOX_PROFILE,
              profiles: [
                DEFAULT_FNOX_PROFILE,
                ...profileNames.filter((name) => name !== DEFAULT_FNOX_PROFILE),
              ],
              requirements: names.map((name) => ({ name, declared: declared.has(name) })),
            };
          }),
          awaitBuild: (project) =>
            FiberMap.get(builds, project).pipe(
              Effect.flatMap((fiber) =>
                Option.isSome(fiber) ? Fiber.await(fiber.value) : Effect.void,
              ),
              Effect.asVoid,
            ),
          awaitRoute: Effect.fn("ProjectLifecycle.awaitRoute")(function* (
            project: string,
            timeout: Duration.Input,
          ) {
            yield* find(project);

            // The first record state that settles the wait; `changes` starts with the current one.
            const settledState = yield* SubscriptionRef.changes(state).pipe(
              Stream.map((records) => routeState(project, records)),
              Stream.filter((each) => each !== "building"),
              Stream.runHead,
              Effect.timeoutOption(timeout),
            );

            const outcome = Option.flatten(settledState);

            if (Option.isNone(outcome)) return "building" satisfies RouteWait;

            if (outcome.value instanceof LifecycleError) return yield* outcome.value;

            return outcome.value;
          }),
          discard: Effect.fn("ProjectLifecycle.discard")(function* (project: string) {
            const record = yield* find(project);

            if (record.operation?.state === "running" || (yield* FiberMap.has(builds, project)))
              return yield* refused("The Project's create is still running");

            // A Project whose scripts failed after the route is still a usable Project.
            if (
              record.sandbox?.available === true ||
              (yield* router.sandboxFor(record.directory)) !== undefined
            )
              return yield* refused("The Project is routed; only a failed create is discarded");

            yield* Effect.scoped(
              Effect.andThen(
                holds.scoped(
                  { kind: "lifecycle", id: record.operation?.id ?? project },
                  {
                    for: "10 minutes",
                    purpose: `Discarding the failed create of ${record.repository}`,
                  },
                ),
                Effect.forEach(
                  record.resources,
                  (resource) =>
                    provisioner
                      .destroy(resource.name)
                      .pipe(
                        Effect.mapError((error) =>
                          refused(
                            `Sandbox ${resource.name} could not be destroyed: ${error.reason}`,
                          ),
                        ),
                      ),
                  { discard: true },
                ),
              ),
            );

            yield* SubscriptionRef.updateEffect(state, (records) => {
              const next = records.filter((each) => each.id !== project);

              return store.save(next).pipe(
                Effect.mapError(() => refused("The Project record could not be removed")),
                Effect.as(next),
              );
            });
          }),
          // Held like a build, so the Brain stays awake while the template is built.
          prepareTemplate: Effect.scoped(
            Effect.andThen(
              holds.scoped(
                { kind: "lifecycle", id: "template" },
                { for: "10 minutes", purpose: "Preparing the Sandbox template" },
              ),
              provisioner.prepareTemplate,
            ),
          ).pipe(Effect.mapError((error) => refused(error.reason))),
        });
      }),
    );
}
