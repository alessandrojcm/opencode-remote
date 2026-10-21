// effect-boundary: NodeHttpServer.make adapts a Node `http.Server` and has no constructor of its own
import { createServer } from "node:http";
import path from "node:path";
import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { SdkPlugins } from "@opencode/core/plugin/sdk";
import { Session } from "@opencode/core/session";
import { SessionRestart } from "@opencode/core/session/execution/restart";
import { createRoutes } from "@opencode/server/routes";
import { Global } from "@opencode/util/global";
import { Health, type BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { Context, Effect, FileSystem, Layer, Option, Redacted, Schedule, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";
import { NetAddress } from "effect/net";
import { BRAIN_HOST_VERSION, BrainHost, OPENCODE_VERSION } from "./brain-plugins/host.ts";
import { BrainPluginGuard } from "./brain-plugins/guard.ts";
import { BrainPlugins, findPluginDirectory } from "./brain-plugins/loader.ts";
import { SpriteTasks } from "./holds/sprite-tasks.ts";
import { TaskHolds } from "./holds/task-holds.ts";
import type { BrainConfig } from "./config.ts";
import { ensureNodePluginRuntime } from "./plugins/runtime.ts";
import { agentFileBackend, findAgentBundle } from "./files/agent.ts";
import { Seams } from "./seams.ts";

export { OPENCODE_VERSION } from "./brain-plugins/host.ts";

/** `GET /healthz`: the scaffold's schema-encoded health response, served without auth. */
export const healthRoute = HttpRouter.route(
  "GET",
  "/healthz",
  HttpServerResponse.schemaJson(Health)({ service: "brain", status: "ok" }),
);

/**
 * The Brain's HTTP application: its own routes first, then everything else to `opencode`,
 * the embedded OpenCode server (which enforces Basic auth itself).
 */
export const brainApplication = <E, R>(
  opencode: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  HttpRouter.toHttpEffect(
    Layer.mergeAll(HttpRouter.addAll([healthRoute]), HttpRouter.add("*", "*", opencode)),
  );

const PluginList = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      state: Schema.Struct({ status: Schema.String, error: Schema.optional(Schema.String) }),
    }),
  ),
});

/**
 * Boots the Brain's RPC Location through the API and waits until every guarded Brain plugin
 * has finished activating there (a cold Location's first plugin list can still be empty).
 * Plugins that failed are logged; the Brain still serves Sessions without them.
 */
const bootBrainLocation = Effect.fn("Brain.bootBrainLocation")(function* (
  url: string,
  password: Redacted.Redacted<string>,
  directory: string,
  ids: readonly string[],
) {
  const client = yield* HttpClient.HttpClient;

  const list = HttpClientRequest.get(new URL("api/plugin", url).href).pipe(
    HttpClientRequest.basicAuth("opencode", Redacted.value(password)),
    HttpClientRequest.setHeader("x-opencode-directory", directory),
    client.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(PluginList)),
  );

  const settled = list.pipe(
    Effect.flatMap(({ data }) => {
      const states = new Map(data.map((plugin) => [plugin.id, plugin.state]));

      return data.length > 0 && ids.every((id) => states.has(id))
        ? Effect.succeed(states)
        : Effect.fail(new Error("Brain plugins still activating"));
    }),
    Effect.retry(Schedule.spaced("100 millis")),
    Effect.timeout("30 seconds"),
  );

  const states = yield* settled.pipe(
    Effect.tapError((error) =>
      Effect.logError("Brain RPC Location did not finish activating its plugins", {
        directory,
        error: String(error),
      }),
    ),
    Effect.option,
  );

  if (Option.isNone(states)) return;

  for (const id of ids) {
    const state = states.value.get(id);

    if (state?.status !== "active")
      yield* Effect.logError("Brain plugin failed to start", { id, error: state?.error });
  }
});

/**
 * Boots the embedded OpenCode server with every routed seam and the Brain plugins, then
 * listens. This is what `opencode serve` does for stock OpenCode, minus the CLI, plus:
 *
 * 1. Brain plugins are registered (`brain.task` first) before any Location boots.
 * 2. Every Sandbox is swept of commands an earlier boot left running, before anything can
 *    start a turn, so a resumed turn never runs beside the command it interrupted.
 * 3. The Brain's RPC Location boots and its plugins activate before the Brain reports ready.
 * 4. Sessions whose execution claim was never released resume.
 */
export const startBrain = Effect.fn("Brain.start")(function* (config: BrainConfig) {
  yield* ensureNodePluginRuntime.pipe(Effect.provide(NodeFileSystem.layer));

  const bundle = yield* findAgentBundle().pipe(Effect.provide(NodeFileSystem.layer));

  // Built in the server's scope: file backends (fs agents) close only when the Brain stops.
  const built = yield* Layer.build(
    Seams.layer({
      routes: config.routes,
      dataDirectory: Global.Path.data,
      stateDirectory: Global.Path.state,
      files: agentFileBackend(bundle),
      brainPluginGuard: config.pluginGuard,
    }),
  );

  const seams = Context.get(built, Seams);

  let url = "";

  const context = yield* Layer.build(
    createRoutes(
      {
        password: Redacted.value(config.password),
        app: { name: "remote-opencode-brain", version: OPENCODE_VERSION },
        // As `opencode serve`: Sessions live in `<data>/opencode.db` (relative paths resolve
        // against the data directory). Without it OpenCode keeps them in memory, and a restart
        // loses every Session.
        database: { path: "opencode.db" },
        // fff is a native indexer of the Brain's disk; routed watches run on the Sandbox instead.
        fs: { fff: false },
      },
      () => (url ? [url] : []),
      seams.replacements,
    ).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices)),
  );

  yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeDirectory(config.brainDirectory, { recursive: true }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

  const pluginDirectory = Option.isSome(config.pluginDirectory)
    ? config.pluginDirectory.value
    : yield* findPluginDirectory().pipe(Effect.provide(NodeFileSystem.layer));

  const sessions = Context.get(context, Session.Service);

  const contains = (root: string, target: string) => {
    const prefix = path.posix.resolve(root);

    return target === prefix || target.startsWith(`${prefix}/`);
  };

  const authorizeProject = ({ directory, sessionID }: BrainGatewayAuthorizeInput) =>
    Effect.gen(function* () {
      // Do not normalize hostile input into a valid route: only accept the canonical form.
      if (
        !path.posix.isAbsolute(directory) ||
        // eslint-disable-next-line no-control-regex -- control characters must not select a routed path.
        /[\u0000-\u001f\u007f-\u009f]/u.test(directory) ||
        directory.includes("//") ||
        directory.split("/").some((part) => part === "." || part === "..") ||
        path.posix.normalize(directory) !== directory
      )
        return false;

      const dataDirectory = path.posix.resolve(Global.Path.data);
      const worktreeDirectory = path.posix.join(dataDirectory, "worktree");

      const learnedWorktree =
        contains(worktreeDirectory, directory) && directory !== worktreeDirectory;

      if (
        [
          config.brainDirectory,
          Global.Path.config,
          Global.Path.state,
          Global.Path.cache,
          Global.Path.tmp,
        ].some((root) => contains(root, directory)) ||
        contains(path.posix.join(dataDirectory, "snapshot"), directory) ||
        (contains(dataDirectory, directory) && !learnedWorktree)
      )
        return false;

      if (sessionID !== undefined) {
        const decodedID = Schema.decodeUnknownOption(Session.SessionSchema.ID)(sessionID);

        if (Option.isNone(decodedID)) return false;

        const info = yield* sessions.get(decodedID.value).pipe(Effect.option);

        if (Option.isNone(info) || info.value.location.directory !== directory) return false;
      }

      return (yield* seams.router.sandboxFor(directory)) !== undefined;
    });

  // The host outlives every plugin instance, so holds survive plugin reloads.
  const brainPlugins = yield* Layer.build(
    BrainPlugins.layer(pluginDirectory).pipe(
      Layer.provideMerge(
        Layer.effect(
          BrainHost,
          Effect.gen(function* () {
            return BrainHost.of({
              version: BRAIN_HOST_VERSION,
              brainDirectory: config.brainDirectory,
              activeSessions: sessions.active,
              authorizeProject,
              holds: yield* TaskHolds,
            });
          }),
        ),
      ),
      Layer.provideMerge(TaskHolds.layer()),
      Layer.provide(
        Option.isSome(config.spriteApi)
          ? SpriteTasks.layer(config.spriteApi.value)
          : SpriteTasks.layerNone,
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(SdkPlugins.Service, Context.get(context, SdkPlugins.Service)),
          Layer.succeed(BrainPluginGuard, seams.brainPlugins),
          NodeFileSystem.layer,
        ),
      ),
    ),
  );

  const plugins = Context.get(brainPlugins, BrainPlugins);

  yield* seams.sweepSandboxes;

  const app = yield* brainApplication(Context.get(context, HttpRouter.HttpRouter).asHttpEffect());

  const http = yield* NodeHttpServer.make(createServer, {
    port: config.port,
    host: config.hostname,
  });

  yield* http.serve(app).pipe(Effect.provide(NodeHttpServer.layerHttpServices));

  const address = http.address;

  url = NetAddress.isUnixPathAddress(address)
    ? `unix://${address.path}`
    : `http://${config.hostname}:${address.port}/`;

  if (!NetAddress.isUnixPathAddress(address))
    yield* bootBrainLocation(
      url,
      config.password,
      config.brainDirectory,
      // Config may switch off unguarded Brain plugins here, so only guarded ones are awaited.
      [...(yield* seams.brainPlugins.guarded)],
    ).pipe(Effect.provide(FetchHttpClient.layer));

  yield* Effect.forkScoped(Context.get(context, SessionRestart.Service).resumeSuspendedSessions);

  return {
    url,
    seams,
    plugins,
    holds: Context.get(brainPlugins, TaskHolds),
  };
});
