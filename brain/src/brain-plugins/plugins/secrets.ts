import { BrainSecretsRpc } from "@remote-opencode/contracts";
import { Plugin } from "@opencode/plugin/effect";
import { Effect, Redacted, type Scope } from "effect";
import { BRAIN_HOST_VERSION, BrainHost } from "../host.ts";

export const serverVersion = BRAIN_HOST_VERSION;

/** User-only control RPC; never registers agent tools or returns Secret values. */
export default Plugin.define<Scope.Scope | BrainHost>({
  id: "brain.secrets",
  effect: Effect.fn("brain.secrets.setup")(function* (context) {
    const host = yield* BrainHost;

    if (context.location.directory !== host.brainDirectory) return;
    const secrets = host.secrets;
    yield* context.rpc
      .register(BrainSecretsRpc, {
        list: ({ directory }) =>
          host.projectSecrets.names(directory).pipe(
            Effect.map((names) => ({ names })),
            Effect.catch((error) => Effect.succeed({ names: [], error: error.reason })),
          ),
        set: ({ directory, name, value }) =>
          host.projectSecrets.set(directory, name, Redacted.make(value)).pipe(
            Effect.as({ ok: true }),
            Effect.catch((error) => Effect.succeed({ ok: false, error: error.reason })),
          ),
        remove: ({ directory, name }) =>
          host.projectSecrets.remove(directory, name).pipe(
            Effect.as({ ok: true }),
            Effect.catch((error) => Effect.succeed({ ok: false, error: error.reason })),
          ),
        tokenStatus: () =>
          secrets.tokenStatus.pipe(
            Effect.map((status) => ({
              ...status,
              handoff: status.handoff ?? ("not-applied" as const),
            })),
            Effect.catch((error) =>
              Effect.succeed({
                configured: false,
                handoff: "not-applied" as const,
                error: error.reason,
              }),
            ),
          ),
        replaceToken: ({ value, expiresAt }) =>
          secrets.replaceToken(Redacted.make(value), expiresAt).pipe(
            Effect.as({ ok: true }),
            Effect.catch((error) => Effect.succeed({ ok: false, error: error.reason })),
          ),
      })
      .pipe(Effect.orDie);
  }),
});
