import { BrainConfigRpc } from "@remote-opencode/contracts";
import { Plugin } from "@opencode/plugin/effect";
import { Effect, type Scope } from "effect";
import { BRAIN_HOST_VERSION, BrainHost } from "../host.ts";

export const serverVersion = BRAIN_HOST_VERSION;

/** Control-plane RPC only; deliberately registers no agent tools. */
export default Plugin.define<Scope.Scope | BrainHost>({
  id: "brain.config",
  effect: Effect.fn("brain.config.setup")(function* (context) {
    const host = yield* BrainHost;

    if (context.location.directory !== host.brainDirectory) return;
    const repos = host.configRepos;
    yield* host.configRecovery.pluginSetup;

    yield* context.rpc
      .register(BrainConfigRpc, {
        recoveryStatus: () => host.configRecovery.status,
        confirmRecovery: (input) =>
          host.configRecovery.confirm(input).pipe(
            Effect.as({ ok: true }),
            Effect.catch((error) => Effect.succeed({ ok: false, error: error.reason })),
          ),
        status: () =>
          Effect.gen(function* () {
            const errors = yield* host.configSyncErrors;

            const states = yield* Effect.forEach(["skills", "opencode"] as const, (kind) =>
              repos.status(kind).pipe(
                Effect.map((status) => ({ status })),
                Effect.catch((error) => Effect.succeed({ error: { kind, message: error.reason } })),
              ),
            );

            return {
              repos: states.flatMap((state) =>
                "status" in state && state.status ? [state.status] : [],
              ),
              errors: [
                ...Object.entries(errors).map(([kind, message]) => ({
                  kind: kind === "skills" ? ("skills" as const) : ("opencode" as const),
                  message: message ?? "Sync failed",
                })),
                ...states.flatMap((state) =>
                  "error" in state && state.error ? [state.error] : [],
                ),
              ],
            };
          }),
        attach: ({ kind, url }) =>
          repos.attach(kind, url).pipe(
            Effect.tap(() => host.setConfigSyncError(kind)),
            Effect.as({ ok: true }),
            Effect.catch((error) => Effect.succeed({ ok: false, error: error.reason })),
          ),
        sync: ({ kind }) =>
          repos.sync(kind).pipe(
            Effect.tap(() => host.setConfigSyncError(kind)),
            Effect.as({ ok: true }),
            Effect.catch((error) =>
              host
                .setConfigSyncError(kind, error.reason)
                .pipe(Effect.as({ ok: false, error: error.reason })),
            ),
          ),
        blueprints: () =>
          repos.discoverBlueprints.pipe(
            Effect.map((names) => ({ names })),
            Effect.catch((error) => Effect.succeed({ names: [], error: error.reason })),
          ),
        customizations: () => host.customizationStatus,
      })
      .pipe(Effect.orDie);
  }),
});
