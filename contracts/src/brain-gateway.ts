import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";

export const BrainGatewayAuthorizeInput = Schema.Struct({
  directory: Schema.String,
  sessionID: Schema.optional(Schema.NonEmptyString),
});

export type BrainGatewayAuthorizeInput = typeof BrainGatewayAuthorizeInput.Type;

export const BrainGatewayAuthorization = Schema.Struct({ allowed: Schema.Boolean });

/** Control-plane authority check; registered only at the Brain's RPC Location. */
export const BrainGatewayRpc = Rpc.define({
  id: "brain.gateway",
  methods: {
    authorize: {
      input: BrainGatewayAuthorizeInput,
      output: BrainGatewayAuthorization,
    },
  },
  events: {},
});
