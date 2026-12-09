import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";

export const SecretName = Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]{0,127}$/));
const Result = Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) });

export const BrainSecretsRpc = Rpc.define({
  id: "brain.secrets",
  methods: {
    list: {
      input: Schema.Struct({ directory: Schema.NonEmptyString }),
      output: Schema.Struct({
        names: Schema.Array(SecretName),
        error: Schema.optional(Schema.String),
      }),
    },
    set: {
      input: Schema.Struct({
        directory: Schema.NonEmptyString,
        name: SecretName,
        value: Schema.String,
      }),
      output: Result,
    },
    remove: {
      input: Schema.Struct({ directory: Schema.NonEmptyString, name: SecretName }),
      output: Result,
    },
    tokenStatus: {
      input: Schema.Struct({}),
      output: Schema.Struct({
        configured: Schema.Boolean,
        expiresAt: Schema.optional(Schema.String),
        handoff: Schema.Literals(["not-applied", "restart-required"]),
        /** The Brain's live Sprites token expires within 30 days (or could not be checked). */
        warning: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    },
    replaceToken: {
      input: Schema.Struct({ value: Schema.NonEmptyString, expiresAt: Schema.String }),
      output: Result,
    },
  },
  events: {},
});
