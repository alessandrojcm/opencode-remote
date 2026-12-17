import { BrainLifecycleRpc } from "@remote-opencode/contracts";
import { Plugin } from "@opencode/plugin/effect";
import { Effect, type Scope } from "effect";
import { DEFAULT_FNOX_PROFILE } from "../../lifecycle/lifecycle.ts";
import { BRAIN_HOST_VERSION, BrainHost } from "../host.ts";

export const serverVersion = BRAIN_HOST_VERSION;

/**
 * User-only control RPC for Projects and Blueprint builds. Registers no agent tools: the agent
 * can neither create nor destroy a Project. Builds run in the server, so a reload of this plugin
 * never interrupts one.
 */
export default Plugin.define<Scope.Scope | BrainHost>({
  id: "brain.lifecycle",
  effect: Effect.fn("brain.lifecycle.setup")(function* (context) {
    const host = yield* BrainHost;

    if (context.location.directory !== host.brainDirectory) return;
    const lifecycle = host.lifecycle;

    const failure = (error: {
      readonly reason: string;
      readonly issues: readonly { readonly field: string; readonly message: string }[];
    }) => Effect.succeed({ ok: false as const, error: error.reason, issues: [...error.issues] });

    yield* context.rpc
      .register(BrainLifecycleRpc, {
        blueprints: () =>
          lifecycle.blueprints.pipe(
            Effect.map((blueprints) => ({ blueprints })),
            Effect.catch((error) => Effect.succeed({ blueprints: [], error: error.reason })),
          ),
        repositories: () =>
          lifecycle.repositories.pipe(
            Effect.map((repositories) => ({ repositories })),
            Effect.catch((error) => Effect.succeed({ repositories: [], error: error.reason })),
          ),
        create: ({ repository, blueprint, inputs, script, secretsConnector }) =>
          lifecycle.create({ repository, blueprint, inputs, script, secretsConnector }).pipe(
            Effect.map((created) => ({ ok: true as const, ...created })),
            Effect.catch(failure),
          ),
        editSetup: ({ project, blueprint, inputs, script }) =>
          lifecycle.editSetup(project, { blueprint, inputs, script }).pipe(
            Effect.map((saved) => ({ ok: true as const, ...saved })),
            Effect.catch(failure),
          ),
        projects: () => lifecycle.projects.pipe(Effect.map((projects) => ({ projects }))),
        status: ({ project }) =>
          lifecycle.status(project).pipe(
            Effect.map((status) => ({ project: status })),
            Effect.catch((error) => Effect.succeed({ error: error.reason })),
          ),
        prepareTemplate: () =>
          lifecycle.prepareTemplate.pipe(
            Effect.map((prepared) => ({ ok: true as const, ...prepared })),
            Effect.catch(failure),
          ),
        cancel: ({ project }) =>
          lifecycle.cancel(project).pipe(
            Effect.as({ ok: true }),
            Effect.catch((error) => Effect.succeed({ ok: false, error: error.reason })),
          ),
        fnoxStatus: ({ project }) =>
          lifecycle.fnoxStatus(project).pipe(
            Effect.map((status) => ({ ...status })),
            Effect.catch((error) =>
              Effect.succeed({
                configured: false,
                profile: DEFAULT_FNOX_PROFILE,
                profiles: [],
                requirements: [],
                error: error.reason,
              }),
            ),
          ),
      })
      .pipe(Effect.orDie);
  }),
});
