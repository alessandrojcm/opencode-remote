import path from "node:path";
import { Context, Effect, FileSystem, Layer, Ref, Schema, SynchronizedRef } from "effect";
import { ChildProcess } from "effect/process";
import { plainWord } from "./words.ts";

/** A Working copy path prefix and the Sandbox that holds it. */
export interface Route {
  readonly prefix: string;
  readonly sandbox: string;
}

/** A route the router will not accept: it would route the Brain's data or move a prefix. */
export class RouteRefused extends Schema.TaggedError<RouteRefused>()("RouteRefused", {
  prefix: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** The learned Project routes could not be read or written. */
export class ProjectRouteStoreError extends Schema.TaggedError<ProjectRouteStoreError>()(
  "ProjectRouteStoreError",
  { file: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `Project routes in ${this.file} could not be read or written`;
  }
}

const GIT_PATH_FLAGS = new Set(["-C", "--git-dir", "--work-tree"]);

const GIT_PATH_ENV = ["GIT_DIR", "GIT_WORK_TREE"] as const;

function contains(prefix: string, target: string) {
  return target === prefix || target.startsWith(prefix === "/" ? "/" : `${prefix}/`);
}

/** Longest prefix first, so a nested route wins over its parent. */
function sorted(routes: readonly Route[]) {
  return routes.toSorted((a, b) => b.prefix.length - a.prefix.length);
}

/** The Sandbox that holds an absolute path in a route table; plain lookup, no state. */
export function sandboxIn(routes: readonly Route[], value: string | undefined) {
  if (!value || !path.posix.isAbsolute(value)) return undefined;

  const target = path.posix.resolve(value);

  return routes.find((route) => contains(route.prefix, target))?.sandbox;
}

function gitSandbox(routes: readonly Route[], command: ChildProcess.StandardCommand) {
  if (path.basename(command.command) !== "git") return undefined;

  const args = command.args.map((arg) => plainWord(arg));

  for (const [index, arg] of args.entries()) {
    if (GIT_PATH_FLAGS.has(arg)) {
      const found = sandboxIn(routes, args[index + 1]);

      if (found) return found;

      continue;
    }

    const equals = arg.indexOf("=");

    if (equals > 0 && GIT_PATH_FLAGS.has(arg.slice(0, equals))) {
      const found = sandboxIn(routes, arg.slice(equals + 1));

      if (found) return found;
    }
  }

  for (const key of GIT_PATH_ENV) {
    const found = sandboxIn(routes, plainWord(command.options.env?.[key]));

    if (found) return found;
  }

  return undefined;
}

/** Where a process runs in a route table: its cwd, or for git its path flags and GIT_DIR. */
export function commandSandboxIn(
  routes: readonly Route[],
  command: ChildProcess.Command,
): string | undefined {
  if (ChildProcess.isPipedCommand(command)) return commandSandboxIn(routes, command.left);

  return sandboxIn(routes, command.options.cwd) ?? gitSandbox(routes, command);
}

/** The table with one more Working copy route, or why it is refused. */
function withRoute(routes: readonly Route[], dataDirectory: string, route: Route) {
  if (!path.posix.isAbsolute(route.prefix))
    return new RouteRefused({
      prefix: route.prefix,
      reason: `Route prefix must be absolute: ${route.prefix}`,
    });

  const prefix = path.posix.resolve(route.prefix);

  if (prefix === "/" || contains(prefix, dataDirectory))
    return new RouteRefused({
      prefix,
      reason: `Route prefix would route the Brain's own data: ${prefix}`,
    });

  const existing = routes.find((item) => item.prefix === prefix);

  if (existing?.sandbox === route.sandbox) return routes;

  if (existing)
    return new RouteRefused({
      prefix,
      reason: `Route ${prefix} already belongs to ${existing.sandbox}, not ${route.sandbox}`,
    });

  return sorted([...routes, { prefix, sandbox: route.sandbox }]);
}

/**
 * OpenCode's per-Project data under the Brain's data directory: the snapshot store is a git dir
 * whose work tree is the Working copy, and default worktrees are Working copies themselves.
 */
function withProject(
  routes: readonly Route[],
  dataDirectory: string,
  projectID: string,
  sandbox: string,
) {
  let next = routes;

  for (const prefix of [
    path.posix.join(dataDirectory, "snapshot", projectID),
    path.posix.join(dataDirectory, "worktree", projectID.slice(0, 6)),
  ]) {
    const existing = next.find((item) => item.prefix === prefix);

    if (existing?.sandbox === sandbox) continue;

    if (existing)
      return new RouteRefused({
        prefix,
        reason: `Project data ${prefix} already belongs to ${existing.sandbox}`,
      });

    next = sorted([...next, { prefix, sandbox }]);
  }

  return next;
}

/**
 * The one routing rule every seam shares: a path under a routed prefix belongs to that
 * prefix's Sandbox, and everything else stays on the Brain. A process goes where its working
 * directory is; git also goes where `-C`, `--git-dir`, `--work-tree` or `GIT_DIR` point.
 *
 * Routes grow at runtime because OpenCode's per-Project data paths (`snapshot/<projectID>`,
 * `worktree/<projectID:6>`) are only known once a Project's identity has been resolved.
 */
export interface Router {
  /** The current table, longest prefix first. */
  readonly routes: Effect.Effect<readonly Route[]>;
  /** Adds a Working copy route, refusing one that would move an existing prefix. */
  readonly add: (route: Route) => Effect.Effect<void, RouteRefused>;
  /** Routes a resolved Project's data paths to its Sandbox, and remembers it across restarts. */
  readonly addProject: (
    projectID: string,
    sandbox: string,
  ) => Effect.Effect<void, RouteRefused | ProjectRouteStoreError>;
  /** Whether the path is exactly a routed prefix (a whole Working copy, never mirrored). */
  readonly isPrefix: (value: string) => Effect.Effect<boolean>;
  /** The Sandbox holding an absolute path, or `undefined` for the Brain. */
  readonly sandboxFor: (value: string | undefined) => Effect.Effect<string | undefined>;
  /** The Sandbox a process runs on, or `undefined` for the Brain. */
  readonly commandSandbox: (command: ChildProcess.Command) => Effect.Effect<string | undefined>;
}

/** Learned Project ID → Sandbox routes, so worktree Locations route at boot. */
export interface ProjectRoutes {
  readonly load: Effect.Effect<Readonly<Record<string, string>>, ProjectRouteStoreError>;
  readonly save: (
    routes: Readonly<Record<string, string>>,
  ) => Effect.Effect<void, ProjectRouteStoreError>;
}

const ProjectRoutesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

export class ProjectRouteStore extends Context.Service<ProjectRouteStore, ProjectRoutes>()(
  "@remote-opencode/ProjectRouteStore",
) {
  /** A JSON file on the Brain's disk. */
  static readonly layer = (file: string) =>
    Layer.effect(
      ProjectRouteStore,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const failed = (cause: unknown) => new ProjectRouteStoreError({ file, cause });

        return ProjectRouteStore.of({
          load: Effect.gen(function* () {
            if (!(yield* fs.exists(file))) return {};

            return yield* Schema.decodeUnknownEffect(ProjectRoutesJson)(
              yield* fs.readFileString(file),
            );
          }).pipe(Effect.mapError(failed)),
          save: (routes) =>
            fs
              .makeDirectory(path.dirname(file), { recursive: true })
              .pipe(
                Effect.andThen(fs.writeFileString(file, `${JSON.stringify(routes, null, 2)}\n`)),
                Effect.mapError(failed),
              ),
        });
      }),
    );

  /** Kept in memory only: tests, and runs that should forget learned routes. */
  static readonly layerMemory = (initial: Readonly<Record<string, string>> = {}) =>
    Layer.effect(
      ProjectRouteStore,
      Effect.gen(function* () {
        const stored = yield* Ref.make(initial);

        return ProjectRouteStore.of({
          load: Ref.get(stored),
          save: (routes) => Ref.set(stored, routes),
        });
      }),
    );
}

export interface RouterOptions {
  readonly routes: readonly Route[];
  readonly dataDirectory: string;
}

export class SandboxRouter extends Context.Service<SandboxRouter, Router>()(
  "@remote-opencode/SandboxRouter",
) {
  /** The route table in a `Ref`, seeded from provisioned routes and the learned Project routes. */
  static readonly layer = (options: RouterOptions) =>
    Layer.effect(
      SandboxRouter,
      Effect.gen(function* () {
        const store = yield* ProjectRouteStore;
        const dataDirectory = path.posix.resolve(options.dataDirectory);

        let initial: readonly Route[] = [];

        for (const route of options.routes) {
          const next = withRoute(initial, dataDirectory, route);

          if (next instanceof RouteRefused) return yield* next;

          initial = next;
        }

        const learned = yield* store.load;

        for (const [projectID, sandbox] of Object.entries(learned)) {
          const next = withProject(initial, dataDirectory, projectID, sandbox);

          if (next instanceof RouteRefused) return yield* next;

          initial = next;
        }

        const table = yield* Ref.make(initial);
        // Saves are serialised, so the file always holds the latest table.
        const projects = yield* SynchronizedRef.make<Readonly<Record<string, string>>>(learned);

        const update = (change: (routes: readonly Route[]) => readonly Route[] | RouteRefused) =>
          Ref.modify(table, (routes) => {
            const next = change(routes);

            return next instanceof RouteRefused ? [next, routes] : [undefined, next];
          }).pipe(Effect.flatMap((refused) => (refused ? Effect.fail(refused) : Effect.void)));

        return SandboxRouter.of({
          routes: Ref.get(table),
          add: (route) => update((routes) => withRoute(routes, dataDirectory, route)),
          addProject: Effect.fn("SandboxRouter.addProject")(function* (projectID, sandbox) {
            yield* update((routes) => withProject(routes, dataDirectory, projectID, sandbox));

            yield* SynchronizedRef.updateEffect(projects, (known) => {
              if (known[projectID] === sandbox) return Effect.succeed(known);

              const next = { ...known, [projectID]: sandbox };

              return store.save(next).pipe(Effect.as(next));
            });
          }),
          isPrefix: (value) =>
            Ref.get(table).pipe(
              Effect.map((routes) => {
                const target = path.posix.resolve(value);

                return routes.some((route) => route.prefix === target);
              }),
            ),
          sandboxFor: (value) =>
            Ref.get(table).pipe(Effect.map((routes) => sandboxIn(routes, value))),
          commandSandbox: (command) =>
            Ref.get(table).pipe(Effect.map((routes) => commandSandboxIn(routes, command))),
        });
      }),
    );
}
