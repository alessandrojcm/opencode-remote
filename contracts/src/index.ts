import { Schema } from "effect";

/** Scaffold-only response, not a product RPC contract. */
export const Health = Schema.Struct({
  service: Schema.Literals(["brain", "worker"]),
  status: Schema.Literal("ok"),
});
