import { Schema } from "effect";

export { Rpc, ProjectArgument, brainDirectory } from "./rpc.ts";

export { BrainTaskRpc, HoldInfo, HoldOwner } from "./brain-task.ts";

/** Scaffold-only response, not a product RPC contract. */
export const Health = Schema.Struct({
  service: Schema.Literals(["brain", "worker"]),
  status: Schema.Literal("ok"),
});
