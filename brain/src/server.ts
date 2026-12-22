// effect-boundary: NodeHttpServer.make adapts a Node `http.Server` and has no constructor of its own
import { createServer } from "node:http";
import { NodeFileSystem, NodeHttpServer, NodeServices, NodeSocket } from "@effect/platform-node";
import path from "node:path";
import { SdkPlugins } from "@opencode/core/plugin/sdk";
import { Session } from "@opencode/core/session";
import { SessionRestart } from "@opencode/core/session/execution/restart";
import { ServerFetch } from "@opencode/server/fetch";
import { createRoutes } from "@opencode/server/routes";
import { Global } from "@opencode/util/global";
import { Health } from "@remote-opencode/contracts";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Ref,
  Schedule,
  Schema,
} from "effect";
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
import { SpriteHolds } from "./holds/sprite-holds.ts";
import { TaskHolds } from "./holds/task-holds.ts";
import type { BrainConfig } from "./config.ts";
import { ensureNodePluginRuntime } from "./plugins/runtime.ts";
import { agentFileBackend } from "./files/agent.ts";
import { SandboxFsAgent } from "./files/sandbox-fs-agent.ts";
import { authorizeProject } from "./project-authority.ts";
import { Seams } from "./seams.ts";
import { ConfigRepoLock, ConfigRepos, type ConfigRepoKind } from "./config-repos/config-repos.ts";
import { FnoxAge } from "./config-repos/fnox-age.ts";
import { SecretError, Secrets } from "./config-repos/secrets.ts";
import { SandboxBaseSetup } from "./lifecycle/base-setup.ts";
import { Blueprints } from "./lifecycle/blueprints.ts";
import { GitHubRepositories } from "./lifecycle/github.ts";
import { ClaudeCode } from "./updates/claude-code.ts";
import { PinRequests } from "./updates/pin-requests.ts";
import { ProjectLifecycle, projectRoutes } from "./lifecycle/lifecycle.ts";
import {
  ProjectPicker,
  pickerFileSystemReplacement,
  withProjectPicker,
} from "./lifecycle/picker.ts";
import { ProjectStore } from "./lifecycle/project-store.ts";
import { SandboxProvisioner } from "./lifecycle/provisioner.ts";
import { SPRITES_INTERNAL_PATH, spriteTransports } from "./routing/sprites-transport.ts";
import { SandboxFileBackend } from "./files/sandbox-files.ts";
import { SandboxRouter } from "./routing/router.ts";
import { SandboxTransports } from "./routing/transport.ts";
import { ExecSocket, Sprites, SpritesSdk } from "@remote-opencode/sprites";
import { readSpritesToken, watchTokenExpiry } from "./lifecycle/token-expiry.ts";

export { OPENCODE_VERSION } from "./brain-plugins/host.ts";

/** `GET /healthz`: the scaffold's schema-encoded health response, served without auth. */
export const healthRoute = HttpRouter.route(
  "GET",
  "/healthz",
  HttpServerResponse.schemaJson(Health)({ service: "brain", status: "ok" }),
);

/**
 * The Brain's HTTP application: its own routes first, then everything else to `opencode`,
 * the embedded OpenCode server (which enforces Basic auth itself). OpenCode's served-handler
 * middleware runs in front, as under `opencode serve`: cross-site browser requests get 403, and
 * CORS admits OpenCode's own clients. Without it the desktop app (`oc://renderer`) cannot reach
 * the Brain, since `createRoutes` alone answers no preflight.
 */
export const brainApplication = <E, R>(
  opencode: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  HttpRouter.toHttpEffect(
    Layer.mergeAll(HttpRouter.addAll([healthRoute]), HttpRouter.add("*", "*", opencode)),
  ).pipe(Effect.map(ServerFetch.middleware({})));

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
 * How Project creation makes Sandboxes. `sprites` reads the Brain's Sprites token file before
 * every API call (`SpritesSdk.layerReloading`), so a rotated token applies without a restart,
 * and makes them reachable over the configured transport; anything missing leaves creation
 * unavailable with the reason rather than failing the boot. `sprites` is the same token's
 * `Sprites`, for the expiry check, when provisioning uses one.
 */
const sandboxProvisioner = Effect.fn("Brain.sandboxProvisioner")(function* (
  config: BrainConfig,
  sshDirectory: string,
) {
  const { lifecycle } = config;

  const unavailable = (reason: string) => ({
    provisioner: SandboxProvisioner.layerUnavailable(reason),
    sprites: Option.none<Layer.Layer<Sprites>>(),
  });

  if (lifecycle.provisioner === "local")
    return {
      provisioner: SandboxProvisioner.layerLocal,
      sprites: Option.none<Layer.Layer<Sprites>>(),
    };

  if (lifecycle.provisioner === "none")
    return unavailable("Project creation needs BRAIN_SANDBOX_TOKEN_FILE");

  if (Option.isNone(config.sandboxTokenFile))
    return unavailable("Sprites provisioning needs BRAIN_SANDBOX_TOKEN_FILE");

  const tokenFile = config.sandboxTokenFile.value;
  const token = readSpritesToken(tokenFile).pipe(Effect.provide(NodeFileSystem.layer));

  if (Option.isNone(yield* Effect.option(token)))
    return unavailable("The Brain's Sprites token file could not be read");

  // Exec dials Node's global WebSocket with the token as a handshake header.
  const sprites = Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(
    Layer.provide(SpritesSdk.layerReloading(token)),
    Layer.provide(ExecSocket.layerWebSocket),
    Layer.provide(NodeSocket.layerWebSocketConstructor),
  );

  const provisioner = SandboxProvisioner.layer({
    directory: sshDirectory,
    sandboxLabel: lifecycle.sandboxLabel,
    template: lifecycle.sandboxTemplate,
    fsAgent: config.fsAgent,
  });

  return {
    provisioner: provisioner.pipe(Layer.provide(sprites), Layer.provide(NodeServices.layer)),
    sprites: Option.some(sprites),
  };
});

/** Waits, without a timeout, until no out-of-band Config repo sync holds `lock`. */
const awaitConfigSyncLock = Effect.fn("Brain.awaitConfigSyncLock")(function* (lock: string) {
  const fs = yield* FileSystem.FileSystem;
  const held = fs.exists(lock).pipe(Effect.orElseSucceed(() => true));

  if (!(yield* held)) return;
  yield* Effect.logWarning(
    "Out-of-band Config repo sync in progress; waiting before startup sync",
    {
      lock,
    },
  );
  yield* held.pipe(
    Effect.repeat({ while: (exists) => exists, schedule: Schedule.spaced("250 millis") }),
  );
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

  // An out-of-band sync (the deployment's agents-config sync) holds this lock while it updates the
  // Config repos. A Brain the Sprite runtime starts meanwhile (crash backoff or an HTTP wake)
  // must not touch Git until it is gone.
  yield* awaitConfigSyncLock(path.join(config.brainDirectory, "config-state", "sync.lock")).pipe(
    Effect.provide(NodeFileSystem.layer),
  );

  const configPaths = {
    skills: path.join(Global.Path.home, ".agents"),
    opencode: Global.Path.config,
  };

  const configContext = yield* Layer.build(
    Layer.merge(ConfigRepos.layer(configPaths), Secrets.layer(Global.Path.config)).pipe(
      Layer.provide(FnoxAge.layer("fnox")),
      Layer.provide(ConfigRepoLock.layer),
      Layer.provide(NodeServices.layer),
    ),
  );

  const configRepos = Context.get(configContext, ConfigRepos);
  const secrets = Context.get(configContext, Secrets);
  const configErrors = yield* Ref.make<Partial<Record<ConfigRepoKind, string>>>({});

  const setConfigSyncError = (kind: ConfigRepoKind, message?: string) =>
    Ref.update(configErrors, (errors) => {
      const next = { ...errors };

      if (message === undefined) delete next[kind];
      else next[kind] = message;

      return next;
    });

  // Sync before OpenCode loads customizations. Each failure is retained for status; the other
  // repository still gets its chance, and a broken remote cannot prevent the Brain starting.
  for (const kind of ["skills", "opencode"] as const) {
    yield* configRepos
      .sync(kind)
      .pipe(
        Effect.catch((error) =>
          setConfigSyncError(kind, error.reason).pipe(
            Effect.andThen(
              Effect.logWarning("Config repo startup sync failed", { kind, reason: error.reason }),
            ),
          ),
        ),
      );
  }

  // Project records route their Working copies from boot, before any seam or sweep starts.
  const lifecycleState = path.join(Global.Path.state, "remote-opencode");

  const projectStore = Context.get(
    yield* Layer.build(
      ProjectStore.layer(path.join(lifecycleState, "projects.json")).pipe(
        Layer.provide(NodeFileSystem.layer),
      ),
    ),
    ProjectStore,
  );

  const projectRouteTable = projectRoutes(yield* projectStore.load);
  const sandboxSshDirectory = path.join(lifecycleState, "sandbox-ssh");

  const listed = (sandbox: string) => {
    const entry = config.routes.sandboxes?.[sandbox];

    return entry ? (entry.ssh ?? {}) : undefined;
  };

  // Built in the server's scope: file backends (fs agents) close only when the Brain stops.
  const built = yield* Layer.build(
    Seams.layer({
      routes: { ...config.routes, routes: [...config.routes.routes, ...projectRouteTable] },
      dataDirectory: Global.Path.data,
      stateDirectory: Global.Path.state,
      files: agentFileBackend.pipe(Layer.provideMerge(SandboxFsAgent.layer(config.fsAgent))),
      // Listed Sandboxes use their routes-file settings (their name as the ssh host by default).
      // Sandboxes Sprites provisioning made are reached with the Brain-owned ssh state over the
      // internal network; a local fixture's are plain ssh hosts too.
      transports:
        config.lifecycle.provisioner === "sprites"
          ? spriteTransports({ directory: sandboxSshDirectory, listed })
          : SandboxTransports.layer(listed, SPRITES_INTERNAL_PATH),
      brainPluginGuard: config.pluginGuard,
    }),
  );

  const seams = Context.get(built, Seams);

  let url = "";

  const customizationStatus = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    const response = yield* HttpClientRequest.get(new URL("api/plugin", url).href).pipe(
      HttpClientRequest.basicAuth("opencode", Redacted.value(config.password)),
      HttpClientRequest.setHeader("x-opencode-directory", config.brainDirectory),
      client.execute,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(PluginList)),
    );

    return {
      plugins: response.data.flatMap((plugin) => {
        if (!plugin.id) return [];

        if (plugin.state.status === "failed")
          return [
            {
              id: plugin.id,
              status: plugin.state.status,
              error: "Plugin failed to load; inspect Brain logs",
            },
          ];

        return [{ id: plugin.id, status: plugin.state.status }];
      }),
    };
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.catch(() =>
      Effect.succeed({ plugins: [], error: "Cannot retrieve customization load status" }),
    ),
  );

  const provisioning = yield* sandboxProvisioner(config, sandboxSshDirectory);
  const provisioner = provisioning.provisioner;
  const tokenWarning = yield* Ref.make<string | undefined>(undefined);

  // The Brain's child token expires; warn before it does.
  if (Option.isSome(provisioning.sprites))
    yield* Effect.forkScoped(
      watchTokenExpiry(tokenWarning).pipe(Effect.provide(provisioning.sprites.value)),
    );

  const lifecycle = ProjectLifecycle.layer({ projectsRoot: config.lifecycle.projectsRoot }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProjectStore, projectStore),
        Blueprints.layer(path.join(Global.Path.config, "blueprints")),
        provisioner,
        SandboxBaseSetup.layer,
        Option.isSome(config.lifecycle.githubGateway)
          ? GitHubRepositories.layer(config.lifecycle.githubGateway.value).pipe(
              Layer.provide(FetchHttpClient.layer),
            )
          : Option.isSome(config.spriteApi)
            ? GitHubRepositories.layerDiscovered().pipe(Layer.provide(FetchHttpClient.layer))
            : GitHubRepositories.layerUnavailable,
        Layer.succeed(ConfigRepos, configRepos),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(SandboxTransports, seams.transports),
            Layer.succeed(SandboxFsAgent, seams.fsAgent),
            NodeServices.layer,
          ),
        ),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(SandboxTransports, seams.transports),
        Layer.succeed(SandboxRouter, seams.router),
        Layer.succeed(SandboxFileBackend, seams.files),
      ),
    ),
  );

  // Built in the server's scope, before OpenCode's routes, which the project picker needs: builds
  // run here, so a plugin reload never interrupts one, and holds outlive every plugin instance.
  const lifecycleContext = yield* Layer.build(
    ProjectPicker.layer({ root: config.lifecycle.projectsRoot }).pipe(
      Layer.provide(
        Layer.mergeAll(Layer.succeed(SandboxRouter, seams.router), NodeFileSystem.layer),
      ),
      Layer.provideMerge(lifecycle),
      Layer.provideMerge(TaskHolds.layer()),
      Layer.provide(
        Option.isSome(config.spriteApi)
          ? SpriteHolds.layerKeepAwake(config.spriteApi.value)
          : SpriteHolds.layerNone,
      ),
    ),
  );

  const picker = Context.get(lifecycleContext, ProjectPicker);
  // Brain plugins get everything but `discard`, which only the User's reopen in the picker may do.
  const { discard: _discard, ...pluginLifecycle } = Context.get(lifecycleContext, ProjectLifecycle);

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
      [
        ...seams.replacements,
        yield* pickerFileSystemReplacement.pipe(Effect.provideService(ProjectPicker, picker)),
      ],
    ).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices)),
  );

  yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeDirectory(config.brainDirectory, { recursive: true }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

  const pluginDirectory = Option.isSome(config.pluginDirectory)
    ? config.pluginDirectory.value
    : yield* findPluginDirectory().pipe(Effect.provide(NodeFileSystem.layer));

  const sessions = Context.get(context, Session.Service);

  const updatesContext = yield* Layer.build(
    Layer.mergeAll(
      Option.isSome(config.updates.toolPrefix)
        ? ClaudeCode.layer({ prefix: config.updates.toolPrefix.value }).pipe(
            Layer.provide(NodeServices.layer),
          )
        : ClaudeCode.layerUnavailable,
      Option.isSome(config.lifecycle.githubGateway)
        ? PinRequests.layer(config.lifecycle.githubGateway.value, config.updates.repository).pipe(
            Layer.provide(FetchHttpClient.layer),
          )
        : Option.isSome(config.spriteApi)
          ? PinRequests.layerDiscovered(config.updates.repository).pipe(
              Layer.provide(FetchHttpClient.layer),
            )
          : PinRequests.layerUnavailable,
    ),
  );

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
              projectSecrets: {
                names: (directory) =>
                  authorizeProject(config.brainDirectory, directory).pipe(
                    Effect.provideService(Seams, seams),
                    Effect.flatMap((allowed) =>
                      allowed
                        ? seams.projectSecrets.names(directory)
                        : Effect.fail(new SecretError({ reason: "Project is not authorized" })),
                    ),
                  ),
                set: (directory, name, value) =>
                  authorizeProject(config.brainDirectory, directory).pipe(
                    Effect.provideService(Seams, seams),
                    Effect.flatMap((allowed) =>
                      allowed
                        ? seams.projectSecrets.set(directory, name, value)
                        : Effect.fail(new SecretError({ reason: "Project is not authorized" })),
                    ),
                  ),
                remove: (directory, name) =>
                  authorizeProject(config.brainDirectory, directory).pipe(
                    Effect.provideService(Seams, seams),
                    Effect.flatMap((allowed) =>
                      allowed
                        ? seams.projectSecrets.remove(directory, name)
                        : Effect.fail(new SecretError({ reason: "Project is not authorized" })),
                    ),
                  ),
              },
              configRepos,
              secrets: {
                ...secrets,
                tokenStatus: Effect.zipWith(
                  secrets.tokenStatus,
                  Ref.get(tokenWarning),
                  (status, warning) => (warning === undefined ? status : { ...status, warning }),
                ),
              },
              configSyncErrors: Ref.get(configErrors),
              setConfigSyncError,
              customizationStatus,
              holds: yield* TaskHolds,
              lifecycle: pluginLifecycle,
              updates: {
                claudeCode: Context.get(updatesContext, ClaudeCode),
                pins: Context.get(updatesContext, PinRequests),
              },
            });
          }),
        ),
      ),
      Layer.provideMerge(Layer.succeedContext(lifecycleContext)),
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

  const app = yield* brainApplication(
    withProjectPicker(Context.get(context, HttpRouter.HttpRouter).asHttpEffect(), {
      // What `createRoutes` builds its `ServerAuth.Config` from (`password` above).
      password: Option.some(Redacted.value(config.password)),
      username: "opencode",
    }).pipe(Effect.provideService(ProjectPicker, picker)),
  );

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
