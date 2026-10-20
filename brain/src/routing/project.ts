import { Effect, Layer } from "effect";
import { Project } from "@opencode/core/project";
import { SandboxRouter } from "./router.ts";

/**
 * Decorates `Project.node`. OpenCode keys each Project's snapshot store and default worktree
 * directory by its Project ID under the Brain's data directory; once a routed directory has
 * resolved to a Project, those paths are routed to the same Sandbox. Two Sandboxes resolving
 * to one Project ID would share those paths, so that dies loudly instead of cross-routing.
 */
export const routedProjectReplacement = Effect.gen(function* () {
  const router = yield* SandboxRouter;

  const addResolvedProject =
    (input: Parameters<Project.Interface["resolve"]>[0]) => (resolved: Project.Resolved) =>
      Effect.gen(function* () {
        const sandbox =
          (yield* router.sandboxFor(resolved.directory)) ?? (yield* router.sandboxFor(input));

        if (sandbox) yield* router.addProject(resolved.id, sandbox).pipe(Effect.orDie);
      });

  return Project.node.replace(
    Project.node.mapLayer((layer) =>
      Layer.effect(
        Project.Service,
        Effect.gen(function* () {
          const project = yield* Project.Service;

          return Project.Service.of({
            ...project,
            resolve: (input) => project.resolve(input).pipe(Effect.tap(addResolvedProject(input))),
          });
        }),
      ).pipe(Layer.provide(layer)),
    ),
  );
});
