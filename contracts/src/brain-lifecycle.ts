import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";
import { ProjectArgument } from "./rpc.ts";

/**
 * `brain.lifecycle`: Projects, their one Sandbox and Blueprint builds (docs/blueprints.md §5).
 * Called at the Brain's RPC Location. Nothing here carries a Secret value, provider token or
 * raw script output.
 */

const Version = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));

const BlueprintId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/));

const VariableName = Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/));

/** A credential-safe validation diagnostic. */
export const LifecycleIssue = Schema.Struct({ field: Schema.String, message: Schema.String });

export const BlueprintSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  /** Absent when the manifest is invalid. */
  version: Schema.optional(Version),
  inputs: Schema.Array(
    Schema.Struct({
      name: VariableName,
      default: Schema.optional(Schema.String),
      required: Schema.Boolean,
    }),
  ),
  /** Requirement names only: not an injection allowlist, never values. */
  secrets: Schema.Array(VariableName),
  issues: Schema.Array(LifecycleIssue),
  /** Projects whose desired or captured setup uses it. */
  projects: Schema.Array(Schema.String),
});

export type BlueprintSummary = typeof BlueprintSummary.Type;

/**
 * Build stages in order (docs/blueprints.md §3). The Project is routed, and can be opened, from
 * `route` on; `blueprint` and `setup` run after it.
 */
export const LifecycleStage = Schema.Literals([
  "admission",
  "sandbox",
  "transport",
  "base",
  "checkout",
  "route",
  "blueprint",
  "setup",
]);

export type LifecycleStage = typeof LifecycleStage.Type;

export const ScriptResult = Schema.Struct({
  /** The Blueprint version (installation) or Project setup version that ran. */
  attempted: Version,
  outcome: Schema.Literals(["succeeded", "failed", "timed-out"]),
  exitCode: Schema.optional(Schema.Number),
  /** Present only when the script completed successfully. */
  successful: Schema.optional(Version),
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
});

export type ScriptResult = typeof ScriptResult.Type;

export const LifecycleOperation = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("create"),
  /** `interrupted`: the Brain stopped mid-build. Nothing is replayed automatically. */
  state: Schema.Literals(["running", "succeeded", "failed", "interrupted", "cancelled"]),
  stage: LifecycleStage,
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  /** Credential-safe; stage, timing and exit status rather than raw output. */
  error: Schema.optional(Schema.String),
});

/**
 * A resource a build created or may have created; deleted only when the User reopens a
 * failed create, which discards it and creates the Project again.
 */
export const LifecycleResource = Schema.Struct({
  kind: Schema.Literal("sprite"),
  name: Schema.String,
  /** `requested`: the create call did not answer, so the Sprite may exist. */
  state: Schema.Literals(["requested", "created"]),
});

const SetupRevision = Schema.Struct({
  blueprint: Schema.String,
  /** Absent when the Blueprint is missing or invalid. */
  blueprintVersion: Schema.optional(Version),
  setupVersion: Version,
  revision: Schema.Number,
});

export const ProjectStatus = Schema.Struct({
  project: Schema.String,
  repository: Schema.String,
  /** The main Working copy, routed to the Sandbox. */
  directory: Schema.String,
  desired: Schema.Struct({
    ...SetupRevision.fields,
    inputs: Schema.Record(Schema.String, Schema.String),
    script: Schema.String,
  }),
  /** What the active Sandbox was built from. */
  captured: Schema.NullOr(SetupRevision),
  sandbox: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      generation: Schema.Number,
      /** Reachable with its Working copies: Sessions may use it, warnings or not. */
      available: Schema.Boolean,
    }),
  ),
  scripts: Schema.Struct({
    install: Schema.NullOr(ScriptResult),
    setup: Schema.NullOr(ScriptResult),
  }),
  warnings: Schema.Array(Schema.String),
  operation: Schema.NullOr(LifecycleOperation),
  resources: Schema.Array(LifecycleResource),
  /** Desired differs from captured: offers Reset, never performs one. Null when unknown. */
  outOfDate: Schema.NullOr(Schema.Boolean),
  /** A missing or invalid desired Blueprint; the active Sandbox is kept. */
  configurationError: Schema.optional(Schema.String),
  secretsConnector: Schema.Boolean,
});

export type ProjectStatus = typeof ProjectStatus.Type;

const SetupInput = Schema.Struct({
  blueprint: BlueprintId,
  inputs: Schema.Record(Schema.String, Schema.String),
  /** Runs from the main Working copy after checkout; may be empty. */
  script: Schema.String,
});

const Failure = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.String,
  issues: Schema.Array(LifecycleIssue),
});

/** Control plane only: no agent tool creates, edits or destroys a Project. */
export const BrainLifecycleRpc = Rpc.define({
  id: "brain.lifecycle",
  methods: {
    blueprints: {
      input: Schema.Struct({}),
      output: Schema.Struct({
        blueprints: Schema.Array(BlueprintSummary),
        error: Schema.optional(Schema.String),
      }),
    },
    /** The GitHub repository picker, through the Brain's GitHub Connector. */
    repositories: {
      input: Schema.Struct({}),
      output: Schema.Struct({
        repositories: Schema.Array(
          Schema.Struct({
            fullName: Schema.String,
            url: Schema.String,
            private: Schema.Boolean,
            defaultBranch: Schema.String,
          }),
        ),
        error: Schema.optional(Schema.String),
      }),
    },
    /**
     * Validates, then starts the build in the background; poll `status`. The Sandbox is
     * available once routed, while the Blueprint and setup scripts may still be running.
     */
    create: {
      input: Schema.Struct({
        /** Credential-free `https://github.com/<owner>/<repo>`. */
        repository: Schema.String,
        ...SetupInput.fields,
        /** Explicit Secrets Connector admission for this Project's Sandbox. */
        secretsConnector: Schema.optional(Schema.Boolean),
      }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          project: Schema.String,
          operation: Schema.String,
        }),
        Failure,
      ]),
    },
    /** Saves the desired setup; runs nothing and never Resets. */
    editSetup: {
      input: Schema.Struct({ ...ProjectArgument.fields, ...SetupInput.fields }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          revision: Schema.Number,
          outOfDate: Schema.NullOr(Schema.Boolean),
        }),
        Failure,
      ]),
    },
    projects: {
      input: Schema.Struct({}),
      output: Schema.Struct({ projects: Schema.Array(ProjectStatus) }),
    },
    status: {
      input: ProjectArgument,
      output: Schema.Struct({
        project: Schema.optional(ProjectStatus),
        error: Schema.optional(Schema.String),
      }),
    },
    /**
     * Builds the Sandbox template's checkpoint for this Brain unless it exists, so the first
     * creation after a release forks at once. The deploy calls it after each release.
     */
    prepareTemplate: {
      input: Schema.Struct({}),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          checkpoint: Schema.String,
          /** Whether this call built it. */
          built: Schema.Boolean,
        }),
        Failure,
      ]),
    },
    /** Interrupts a running build; its resources stay recorded, nothing is destroyed. */
    cancel: {
      input: ProjectArgument,
      output: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    },
    /** Names and declaration status only; no values or provider tokens. */
    fnoxStatus: {
      input: ProjectArgument,
      output: Schema.Struct({
        /**
         * The profile activation loads: base setup selects none, so fnox's `default` (development).
         * Live-service values need an explicit `FNOX_PROFILE`.
         */
        profile: Schema.String,
        profiles: Schema.Array(Schema.String),
        requirements: Schema.Array(Schema.Struct({ name: VariableName, declared: Schema.Boolean })),
        configured: Schema.Boolean,
        error: Schema.optional(Schema.String),
      }),
    },
  },
  events: {},
});
