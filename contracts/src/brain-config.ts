import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";

export const ConfigRepoKind = Schema.Literals(["skills", "opencode"]);

const Revision = Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40,64}$/)));

const BootId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
);

export const ConfigRevisions = Schema.Struct({ skills: Revision, opencode: Revision });

export const ConfigCheckpoint = Schema.Struct({
  version: Schema.Literal(1),
  verified: Schema.Literal(true),
  bootId: BootId,
  revisions: ConfigRevisions,
});

export const ConfigCandidate = Schema.Struct({
  bootId: BootId,
  revisions: ConfigRevisions,
  valid: Schema.Boolean,
  verified: Schema.Literal(false),
});

export const ConfigRepoStatus = Schema.Struct({
  kind: ConfigRepoKind,
  attached: Schema.Boolean,
  revision: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40,64}$/))),
  dirty: Schema.Boolean,
  conflict: Schema.Boolean,
  recoveryPinned: Schema.optional(Schema.Boolean),
});

const OperationResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
});

const StatusResult = Schema.Struct({
  repos: Schema.Array(ConfigRepoStatus),
  errors: Schema.Array(Schema.Struct({ kind: ConfigRepoKind, message: Schema.String })),
});

/** Control plane only: no agent-facing tool grants repository attachment. */
export const BrainConfigRpc = Rpc.define({
  id: "brain.config",
  methods: {
    recoveryStatus: {
      input: Schema.Struct({}),
      output: Schema.Struct({
        candidate: ConfigCandidate,
        checkpoint: Schema.NullOr(ConfigCheckpoint),
      }),
    },
    confirmRecovery: {
      input: Schema.Struct({
        bootId: BootId,
        revisions: ConfigRevisions,
        acknowledged: Schema.Literal(true),
      }),
      output: OperationResult,
    },
    status: { input: Schema.Struct({}), output: StatusResult },
    attach: {
      input: Schema.Struct({ kind: ConfigRepoKind, url: Schema.String }),
      output: OperationResult,
    },
    sync: { input: Schema.Struct({ kind: ConfigRepoKind }), output: OperationResult },
    blueprints: {
      input: Schema.Struct({}),
      output: Schema.Struct({
        names: Schema.Array(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    },
    customizations: {
      input: Schema.Struct({}),
      output: Schema.Struct({
        plugins: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            status: Schema.String,
            error: Schema.optional(Schema.String),
          }),
        ),
        error: Schema.optional(Schema.String),
      }),
    },
  },
  events: {},
});
