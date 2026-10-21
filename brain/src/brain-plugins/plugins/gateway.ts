import { BrainGatewayRpc } from "@remote-opencode/contracts";
import { Plugin } from "@opencode/plugin/effect";
import { Effect, type Scope } from "effect";
import { BRAIN_HOST_VERSION, BrainHost } from "../host.ts";

export const serverVersion = BRAIN_HOST_VERSION;

/** The Worker's only Brain-side authority check, available before any Project Location boots. */
export default Plugin.define<Scope.Scope | BrainHost>({
  id: "brain.gateway",
  effect: Effect.fn("brain.gateway.setup")(function* (context) {
    const host = yield* BrainHost;

    if (context.location.directory !== host.brainDirectory) return;

    yield* context.rpc
      .register(BrainGatewayRpc, {
        authorize: (input) =>
          host.authorizeProject(input).pipe(Effect.map((allowed) => ({ allowed }))),
      })
      .pipe(Effect.orDie);
  }),
});
