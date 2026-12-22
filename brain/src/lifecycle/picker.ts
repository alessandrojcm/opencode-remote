import path from "node:path";
import { FileSystem as OpenCodeFileSystem } from "@opencode/core/filesystem";
import { Location } from "@opencode/core/location";
import { RelativePath } from "@opencode/core/schema";
import type { ServerAuth } from "@opencode/server/auth";
import { authorizedRequest } from "@opencode/server/middleware/authorization";
import { Context, Duration, Effect, FileSystem, Layer, Option, Schema, Semaphore } from "effect";
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SandboxRouter } from "../routing/router.ts";
import { DEFAULT_PROJECT_SETUP, ProjectLifecycle } from "./lifecycle.ts";

/**
 * Opening a picker folder as a Project did not give a routed Project:
 *
 * - `building`: its create is still running after the wait; reopening waits on the same create;
 * - `unavailable`: nothing can be created for the path (an owner folder, or a repository the
 *   User cannot create a Project from: private, unknown or a Config repo); nothing was created;
 * - `failed`: the create ended without a route; reopening discards it and creates again.
 */
export class ProjectOpenError extends Schema.TaggedError<ProjectOpenError>()("ProjectOpenError", {
  directory: Schema.String,
  outcome: Schema.Literals(["building", "unavailable", "failed"]),
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** Where a path sits in the picker's tree under its root. */
export type PickerPlace =
  | { readonly kind: "root" }
  | { readonly kind: "owner"; readonly owner: string }
  | {
      readonly kind: "repository";
      readonly owner: string;
      readonly name: string;
      /** The repository folder, `<root>/<owner>/<name>`, which the path is or is inside. */
      readonly directory: string;
      /** Whether the path is the repository folder itself rather than something inside it. */
      readonly exact: boolean;
    };

/** The place of an absolute path under `root`, or undefined outside it. */
export function pickerPlace(root: string, value: string): PickerPlace | undefined {
  if (!path.posix.isAbsolute(value)) return undefined;

  const relative = path.posix.relative(path.posix.resolve(root), path.posix.resolve(value));

  if (relative === "") return { kind: "root" };

  if (relative === ".." || relative.startsWith("../")) return undefined;

  const [owner = "", name, ...rest] = relative.split("/");

  if (name === undefined) return { kind: "owner", owner };

  return {
    kind: "repository",
    owner,
    name,
    directory: path.posix.join(path.posix.resolve(root), owner, name),
    exact: rest.length === 0,
  };
}

/**
 * Owner → repository names, sorted, from `owner/name` pairs. A `Map`, so names such as
 * `constructor` or `__proto__` are ordinary keys rather than inherited properties.
 */
export function pickerTree(names: readonly string[]) {
  const tree = new Map<string, string[]>();

  for (const fullName of names) {
    const [owner, name] = fullName.split("/");

    if (!owner || !name) continue;

    const repositories = tree.get(owner) ?? [];

    if (!repositories.includes(name)) repositories.push(name);

    tree.set(owner, repositories);
  }

  for (const repositories of tree.values()) repositories.sort();

  return tree;
}

/** What `pickerTree` builds: owner → sorted repository names. */
export type PickerTree = ReadonlyMap<string, readonly string[]>;

/** Whether `query`'s characters appear in `target` in order, ignoring case. */
function subsequence(query: string, target: string) {
  let at = 0;

  for (const character of target) if (character === query[at]) at++;

  return at === query.length;
}

/**
 * The folders under `place` (the root or an owner folder) that match `query`, as paths relative
 * to it ending in `/`: substring matches on the repository name first, then any in-order match
 * of the whole relative path, shortest first.
 */
export function pickerMatches(
  tree: PickerTree,
  place: { readonly kind: "root" } | { readonly kind: "owner"; readonly owner: string },
  query: string,
  limit: number,
) {
  const candidates =
    place.kind === "root"
      ? [...tree].flatMap(([owner, names]) => [
          `${owner}/`,
          ...names.map((name) => `${owner}/${name}/`),
        ])
      : (tree.get(place.owner) ?? []).map((name) => `${name}/`);

  const wanted = query.toLowerCase().replace(/\/+$/, "");

  if (wanted === "") return candidates.slice(0, limit);

  const scored = candidates.flatMap((candidate) => {
    const target = candidate.slice(0, -1).toLowerCase();
    const last = target.split("/").at(-1) ?? target;

    if (target.includes(wanted) || last.includes(wanted))
      return [{ candidate, rank: last.includes(wanted) ? 0 : 1 }];

    return subsequence(wanted, target) ? [{ candidate, rank: 2 }] : [];
  });

  return scored
    .toSorted((a, b) => a.rank - b.rank || a.candidate.length - b.candidate.length)
    .slice(0, limit)
    .map((each) => each.candidate);
}

export interface ProjectPickerInterface {
  /** The directory a request that names no Location opens; none when the picker has no root. */
  readonly defaultDirectory: Option.Option<string>;
  /**
   * The folder names the picker shows at `directory`: owners at the root, an owner's
   * repositories and existing Projects, and nothing inside a repository without a Project.
   * None when the path is not a picker folder (outside the root, a routed Working copy, or an
   * unknown owner or repository), so the real directory is listed. Never creates anything.
   */
  readonly list: (directory: string) => Effect.Effect<Option.Option<readonly string[]>>;
  /**
   * Folders under Location `directory` matching `query`, relative to it and ending in `/`:
   * repository and owner names, whether or not they have a Project. None when `directory` is
   * not a picker folder. Never creates anything.
   */
  readonly find: (
    directory: string,
    input: {
      readonly query: string;
      readonly type?: "file" | "directory" | undefined;
      readonly limit?: number | undefined;
    },
  ) => Effect.Effect<Option.Option<readonly string[]>>;
  /**
   * Makes the Project of a Location directory usable before OpenCode builds that Location. A
   * path inside a repository folder without a Project creates it (or waits on its running
   * create) and waits for its route; a failed create is discarded and created again. Paths
   * outside repository folders, and routed ones, pass untouched.
   */
  readonly open: (directory: string) => Effect.Effect<void, ProjectOpenError>;
}

export interface ProjectPickerOptions {
  /** The picker's root and the default Location: the Projects root (`/projects`). */
  readonly root: string;
  /** How long opening waits for a create's route before answering "still building" (45 s). */
  readonly openTimeout?: Duration.Input | undefined;
}

/**
 * The stock apps' "Open project" picker over the User's GitHub repositories (ticket 79). OpenCode
 * has no hook for the picker, which fills itself from the server's `file.list`/`file.find` and
 * opens a folder by sending its path as a Location, so the Brain intercepts both: listings and
 * searches through `pickerFileSystemReplacement`, and opening through `withProjectPicker`.
 */
export class ProjectPicker extends Context.Service<ProjectPicker, ProjectPickerInterface>()(
  "@remote-opencode/ProjectPicker",
) {
  /**
   * Repositories from `ProjectLifecycle.repositories` (public, not Config repos) and existing
   * Projects from its records; opening creates with `DEFAULT_PROJECT_SETUP`. The root is made at
   * boot so it can be the default Location; when it cannot be, requests keep OpenCode's default.
   */
  static readonly layer = (options: ProjectPickerOptions) =>
    Layer.effect(
      ProjectPicker,
      Effect.gen(function* () {
        const lifecycle = yield* ProjectLifecycle;
        const router = yield* SandboxRouter;
        const fs = yield* FileSystem.FileSystem;
        const root = path.posix.resolve(options.root);
        const openTimeout = options.openTimeout ?? "45 seconds";
        // Finding a record and starting its create is one step, so concurrent opens share it.
        const admission = yield* Semaphore.make(1);

        const made = yield* fs.makeDirectory(root, { recursive: true }).pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logError("The project picker's root could not be made; it is not the default", {
              root,
              error: error.message,
            }).pipe(Effect.as(false)),
          ),
        );

        const projectsUnder = lifecycle.projects.pipe(
          Effect.map((projects) =>
            projects.flatMap((project) => {
              const place = pickerPlace(root, project.directory);

              return place?.kind === "repository" && place.exact ? [project] : [];
            }),
          ),
        );

        /** Every folder the picker shows; a repository list failure leaves existing Projects. */
        const tree = Effect.gen(function* () {
          const repositories = yield* lifecycle.repositories.pipe(
            Effect.catch((error) =>
              Effect.logWarning("The project picker cannot list GitHub repositories", {
                reason: error.reason,
              }).pipe(Effect.as([])),
            ),
          );

          const projects = yield* projectsUnder;

          return pickerTree([
            ...repositories.map((repository) => repository.fullName),
            ...projects.map((project) => path.posix.relative(root, project.directory)),
          ]);
        });

        /**
         * The place of a path that is the picker's to answer: under the root and not routed. The
         * requested path's own route is checked first, so any configured route under the root
         * (owner-shaped, such as `/projects/legacy`, or nested inside a repository folder) keeps
         * working as a Working copy. A route contains everything below its prefix, so a routed
         * repository folder covers the paths inside it too.
         */
        const virtualPlace = Effect.fn("ProjectPicker.virtualPlace")(function* (directory: string) {
          if ((yield* router.sandboxFor(directory)) !== undefined) return undefined;

          return pickerPlace(root, directory);
        });

        const list = Effect.fn("ProjectPicker.list")(function* (directory: string) {
          const place = yield* virtualPlace(directory);

          if (place === undefined) return Option.none();

          const folders = yield* tree;

          if (place.kind === "root") return Option.some([...folders.keys()].toSorted());

          const names = folders.get(place.owner);

          if (names === undefined) return Option.none();

          if (place.kind === "owner") return Option.some(names);

          return place.exact && names.includes(place.name) ? Option.some([]) : Option.none();
        });

        const find = Effect.fn("ProjectPicker.find")(function* (
          directory: string,
          input: Parameters<ProjectPickerInterface["find"]>[1],
        ) {
          const place = yield* virtualPlace(directory);

          if (place === undefined) return Option.none();

          if (place.kind === "repository" || input.type === "file") return Option.some([]);

          return Option.some(pickerMatches(yield* tree, place, input.query, input.limit ?? 50));
        });

        /** The running or new create of a repository folder's Project. */
        const admit = Effect.fn("ProjectPicker.admit")(function* (
          place: Extract<PickerPlace, { kind: "repository" }>,
        ) {
          const unavailable = (reason: string) =>
            new ProjectOpenError({ directory: place.directory, outcome: "unavailable", reason });

          const existing = (yield* projectsUnder).find(
            (project) => project.directory === place.directory,
          );

          if (existing?.sandbox?.available === true) return Option.none<string>();

          if (existing?.operation?.state === "running") return Option.some(existing.project);

          const fullName = `${place.owner}/${place.name}`;

          const repositories = yield* lifecycle.repositories.pipe(
            Effect.mapError((error) =>
              unavailable(`${fullName} cannot be opened: ${error.reason}`),
            ),
          );

          if (!repositories.some((repository) => repository.fullName === fullName))
            return yield* unavailable(
              `${fullName} is not one of your public GitHub repositories; private repositories cannot be opened yet`,
            );

          // A create that ended without a route: its Sandbox goes and the Project starts over.
          if (existing)
            yield* lifecycle.discard(existing.project).pipe(
              Effect.mapError(
                (error) =>
                  new ProjectOpenError({
                    directory: place.directory,
                    outcome: "failed",
                    reason: `The failed create of ${fullName} could not be discarded: ${error.reason}`,
                  }),
              ),
            );

          const created = yield* lifecycle
            .create({ repository: `https://github.com/${fullName}`, ...DEFAULT_PROJECT_SETUP })
            .pipe(
              Effect.mapError(
                (error) =>
                  new ProjectOpenError({
                    directory: place.directory,
                    outcome: "failed",
                    reason: `${fullName} could not be created: ${error.reason}`,
                  }),
              ),
            );

          yield* Effect.logInfo("creating a Project opened from the picker", {
            repository: fullName,
            project: created.project,
          });

          return Option.some(created.project);
        });

        const open = Effect.fn("ProjectPicker.open")(function* (directory: string) {
          const place = yield* virtualPlace(directory);

          if (place === undefined || place.kind === "root") return;

          if (place.kind === "owner")
            return yield* new ProjectOpenError({
              directory,
              outcome: "unavailable",
              reason: `${directory} is an owner folder; open one of its repositories`,
            });

          const project = yield* admission.withPermit(admit(place));

          if (Option.isNone(project)) return;

          const fullName = `${place.owner}/${place.name}`;

          const wait = yield* lifecycle.awaitRoute(project.value, openTimeout).pipe(
            Effect.mapError(
              (error) =>
                new ProjectOpenError({
                  directory: place.directory,
                  outcome: "failed",
                  reason: `Creating ${fullName} failed: ${error.reason}. Open it again to retry.`,
                }),
            ),
          );

          if (wait === "building")
            return yield* new ProjectOpenError({
              directory: place.directory,
              outcome: "building",
              reason: `${fullName} is still being set up; open it again to keep waiting.`,
            });
        });

        return ProjectPicker.of({
          defaultDirectory: made ? Option.some(root) : Option.none(),
          list,
          find,
          open,
        });
      }),
    );

  /** No picker: folders list as they are on disk and opening creates nothing. */
  static readonly layerNone = Layer.succeed(
    ProjectPicker,
    ProjectPicker.of({
      defaultDirectory: Option.none(),
      list: () => Effect.succeedNone,
      find: () => Effect.succeedNone,
      open: () => Effect.void,
    }),
  );
}

/**
 * Decorates OpenCode's `FileSystem.node`, the service behind `file.list` and `file.find`, with the
 * picker's folders. The Location's own directory is read from the node's context; the
 * replacement falls back to the stock service wherever the picker answers none.
 */
export const pickerFileSystemReplacement = Effect.gen(function* () {
  const picker = yield* ProjectPicker;

  return OpenCodeFileSystem.node.replace(
    OpenCodeFileSystem.node.mapLayer((layer) =>
      Layer.effect(
        OpenCodeFileSystem.Service,
        Effect.gen(function* () {
          const base = yield* OpenCodeFileSystem.Service;
          const location = yield* Effect.serviceOption(Location.Service);

          if (Option.isNone(location)) return base;

          const at = location.value.directory;

          /** Folder entries for paths relative to the Location, each ending in `/`. */
          const folders = (relatives: readonly string[]) =>
            relatives.map((relative) =>
              OpenCodeFileSystem.Entry.make({
                path: RelativePath.make(relative),
                type: "directory",
              }),
            );

          return OpenCodeFileSystem.Service.of({
            ...base,
            list: (input) => {
              const directory = path.posix.resolve(at, input?.path ?? ".");

              const relative = (name: string) =>
                `${path.posix.relative(at, path.posix.join(directory, name))}/`;

              return picker
                .list(directory)
                .pipe(
                  Effect.flatMap((names) =>
                    Option.isSome(names)
                      ? Effect.succeed(folders(names.value.map(relative)))
                      : base.list(input),
                  ),
                );
            },
            find: (input) =>
              picker
                .find(at, input)
                .pipe(
                  Effect.flatMap((found) =>
                    Option.isSome(found) ? Effect.succeed(folders(found.value)) : base.find(input),
                  ),
                ),
          });
        }),
      ).pipe(Layer.provide(layer)),
    ),
  );
});

const LOCATION_HEADER = "x-opencode-directory";

const LOCATION_QUERY = "location[directory]";

/**
 * The directory a request names as its Location, read as OpenCode's Location middleware reads it
 * (the `location[directory]` query, then the `x-opencode-directory` header), or undefined.
 */
export function requestDirectory(url: string, headers: Headers.Headers) {
  const query = new URL(url, "http://localhost").searchParams.get(LOCATION_QUERY);

  if (query) return query;

  const header = headers[LOCATION_HEADER];

  if (!header) return undefined;

  try {
    return decodeURIComponent(header);
  } catch {
    return header;
  }
}

const STATUS: Record<ProjectOpenError["outcome"], number> = {
  building: 503,
  unavailable: 404,
  failed: 503,
};

/** The body of OpenCode's `LocationNotFoundError` (`@opencode/protocol/errors`), 404. */
const LocationNotFoundBody = Schema.TaggedStruct("LocationNotFoundError", {
  location: Schema.Struct({ directory: Schema.String }),
  message: Schema.String,
});

/** The body of OpenCode's `ServiceUnavailableError`, 503. */
const ServiceUnavailableBody = Schema.TaggedStruct("ServiceUnavailableError", {
  service: Schema.String,
  message: Schema.String,
});

/** A refused open in OpenCode's error shapes: the apps show `message`. */
function openErrorResponse(error: ProjectOpenError) {
  const body =
    error.outcome === "unavailable"
      ? LocationNotFoundBody.make({
          location: { directory: error.directory },
          message: error.reason,
        })
      : ServiceUnavailableBody.make({ service: "project", message: error.reason });

  return HttpServerResponse.jsonUnsafe(body, { status: STATUS[error.outcome] });
}

/**
 * Runs `handler` (the embedded OpenCode server) after the picker has seen the request: a request
 * naming no Location gets the picker's root as its Location, and one naming a repository folder
 * waits until that Project is routed, or gets the reason it is not.
 *
 * Only an authorized request reaches the picker, checked exactly as OpenCode's own Authorization
 * middleware checks it (`authorizedRequest`: Basic or `auth_token`, pairing sessions, the session
 * cookie, constant-time) against `auth`, the same password `createRoutes` gets. Any other request
 * goes to OpenCode untouched, which answers 401 or validates its own tickets, so an unauthenticated
 * request can neither create nor discard a Sandbox.
 */
export const withProjectPicker = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  auth: ServerAuth.Info,
) =>
  Effect.gen(function* () {
    const picker = yield* ProjectPicker;
    const request = yield* HttpServerRequest.HttpServerRequest;

    const authorized = yield* Effect.flatMap(HttpServerRequest.HttpServerRequest, (current) =>
      authorizedRequest(current, auth),
    );

    if (!authorized) return yield* handler;

    const directory = requestDirectory(request.url, request.headers);

    if (directory === undefined) {
      if (Option.isNone(picker.defaultDirectory)) return yield* handler;

      const located = request.modify({
        headers: Headers.set(
          request.headers,
          LOCATION_HEADER,
          encodeURIComponent(picker.defaultDirectory.value),
        ),
      });

      return yield* handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, located),
      );
    }

    const refused = yield* picker
      .open(directory)
      .pipe(Effect.match({ onFailure: Option.some, onSuccess: () => Option.none() }));

    if (Option.isSome(refused)) return openErrorResponse(refused.value);

    return yield* handler;
  });
