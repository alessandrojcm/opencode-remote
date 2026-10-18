import { Schema } from "effect";

export { Rpc, ProjectArgument, brainDirectory } from "./rpc.ts";

/** Scaffold-only response, not a product RPC contract. */
export const Health = Schema.Struct({
  service: Schema.Literals(["brain", "worker"]),
  status: Schema.Literal("ok"),
});
