// effect-boundary: NodeHttpServer.make adapts a Node `http.Server` and has no constructor of its own
import { createServer } from "node:http";
import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { SessionRestart } from "@opencode/core/session/execution/restart";
import { createRoutes } from "@opencode/server/routes";
import { Global } from "@opencode/util/global";
import { Health } from "@remote-opencode/contracts";
import { Context, Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { NetAddress } from "effect/net";
import type { BrainConfig } from "./config.ts";
import { ensureNodePluginRuntime } from "./plugins/runtime.ts";
import { agentFileBackend, findAgentBundle } from "./files/agent.ts";
import { Seams } from "./seams.ts";

/** The pinned OpenCode release whose internal layer nodes the seams replace. */
export const OPENCODE_VERSION = "2.0.32";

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

/**
 * Boots the embedded OpenCode server with every routed seam, then listens. This is what
 * `opencode serve` does for stock OpenCode, minus the CLI: the plugin runtime is installed
 * before routes build, Basic auth is enforced by the routes' password, and Sessions whose
 * execution claim was never released resume once the application is built.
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

  yield* Effect.forkScoped(Context.get(context, SessionRestart.Service).resumeSuspendedSessions);

  return { url, seams };
});
