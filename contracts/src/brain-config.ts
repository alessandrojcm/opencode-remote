import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";

export const ConfigRepoKind = Schema.Literals(["skills", "opencode"]);

export const ConfigRepoStatus = Schema.Struct({
  kind: ConfigRepoKind,
  attached: Schema.Boolean,
  revision: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40,64}$/))),
  dirty: Schema.Boolean,
  conflict: Schema.Boolean,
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
