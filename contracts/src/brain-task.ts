import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";

/**
 * Who holds the Brain awake, and for what. `kind` names the consumer class (`turn`,
 * `lifecycle`, `oauth`, `push`, …); `id` is unique within it (a Session ID, a pending login's
 * state, a Project). One owner is one hold: acquiring it again extends it.
 */
export const HoldOwner = Schema.Struct({
  kind: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/)),
  id: Schema.NonEmptyString,
});

export type HoldOwner = typeof HoldOwner.Type;

export const HoldInfo = Schema.Struct({
  owner: HoldOwner,
  purpose: Schema.optional(Schema.String),
  /** When the hold ends unless its owner renews it (ISO 8601). */
  expiresAt: Schema.String,
  /** The Sprite-side hold name that carries it (its Sprite Task on Sprites 1). */
  task: Schema.String,
});

export type HoldInfo = typeof HoldInfo.Type;

/**
 * `brain.task`, the guarded Brain plugin that holds the Brain awake while turns run. Called at
 * the Brain's RPC Location (`brainDirectory`).
 */
export const BrainTaskRpc = Rpc.define({
  id: "brain.task",
  methods: {
    /** Every live hold, whichever consumer took it. */
    holds: { input: Schema.Struct({}), output: Schema.Array(HoldInfo) },
  },
  events: {},
});
