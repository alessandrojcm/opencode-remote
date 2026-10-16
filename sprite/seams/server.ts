/**
 * THROWAWAY SPIKE (ticket 22): an embedded OpenCode server whose host seams
 * route by path. Every Location stays local (no workspaceID); underneath, three
 * LayerNode overrides send anything under the Project's path, and the snapshot
 * store, to the Sandbox:
 *
 *   CrossSpawnSpawner.node  -> processes by cwd (and git's -C/--git-dir/--work-tree)
 *   FSUtil.node             -> FileSystem calls by path, through one fs agent per Sandbox
 *   Environment.node        -> tool file operations by path, through exec-default scripts
 *   Pty.node (decorated)    -> a terminal on a routed cwd runs `ssh -tt` to the Sandbox
 *   ConfigPluginSource.node (decorated) -> `.opencode/` is rsynced to the same path on the Brain
 *                              before each plugin activation, because the plugin loader reads raw disk
 *   Watcher.nativeNode      -> watches on routed paths run inside the Sandbox's fs agent
 *
 * Ticket 23: plugins get `@remote-opencode/sandbox` (sandbox-api.ts), a routed
 * file and process API, and a guardrail warns about plugins that use node:fs,
 * child_process or Bun's spawn/file APIs directly (plugin-guard.ts).
 *
 * Env: SPIKE_PORT (8092), SPIKE_PASSWORD, SPIKE_SANDBOX (sbx-hono-2), SPIKE_ROUTES (0 = route nothing),
 *      SPIKE_PROJECT (/projects/honojs/hono), XDG_* (must be spike dirs).
 * GET /spike/stats -> remote calls by seam since the last reset (DELETE resets);
 * GET /spike/recent?n= -> the last remote calls.
 * GET /spike/plugin-warnings -> plugins the guardrail flagged, with what for.
 *
 * Ticket 24: the server registers the Brain plugins (brain/plugins/*.ts) through
 * `SdkPlugins.register`, boots the Brain's RPC Location (SPIKE_BRAIN_DIR, /srv/brain)
 * at startup, and keeps the guarded `brain.*` IDs on against config removes
 * (SPIKE_BRAIN_GUARD=0 turns the guard off).
 * GET /spike/brain -> loaded Brain plugins and the guard state;
 * POST /spike/brain/load {"file", "afterMs"?} -> import and register a Brain plugin file (hot reload);
 * POST /spike/brain/guard {"on"} -> switch the guard (re-registers nothing; edit config to re-resolve).
 */
import { Context, Effect, FileSystem, Layer, ManagedRuntime } from "effect"
import { HttpEffect, HttpRouter } from "effect/http"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"
import { createRoutes } from "@opencode/server/routes"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { Environment } from "@opencode/core/environment/index"
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { makeAgentClient } from "./agent-client"
import { routedEnvironmentNode } from "./environment"
import { makePluginGuard } from "./plugin-guard"
import { makePluginMirror } from "./plugin-mirror"
import { routedPluginSourceReplacement } from "./plugins"
import { routedPtyReplacement } from "./pty"
import { routedWatcherLayer } from "./watcher"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { makeRemoteFileSystem, type RemoteFileSystem } from "./remote-fs"
import { routedFSUtilLayer } from "./routed-fs"
import { makeRouter } from "./route"
import { makeSandboxBackend, makeSandboxModule, provideSandboxModule } from "./sandbox-api"
import { makeRoutedSpawner, makeSandboxSpawner, sweepLine } from "./spawner"
import { makeStats } from "./stats"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Session } from "@opencode/core/session"
import { makeBrainLoader } from "./brain/loader"
import { SERVER_VERSION, type BrainHost } from "./brain/host"

// The CLI does this at startup (packages/cli/src/index.ts). Without it, any plugin that
// imports the host's `effect` or `@opencode/plugin` fails to load in an embedded server.
ensurePluginRuntime()

const PORT = Number(Bun.env.SPIKE_PORT ?? 8092)
const SANDBOX = Bun.env.SPIKE_SANDBOX ?? "sbx-hono-2"
const PROJECT = Bun.env.SPIKE_PROJECT ?? "/projects/honojs/hono"
const password = Bun.env.SPIKE_PASSWORD
if (!password) throw new Error("SPIKE_PASSWORD is required")
const dataHome = Bun.env.XDG_DATA_HOME
if (!dataHome?.includes("spike")) throw new Error("set XDG_DATA_HOME to a spike directory first")

const BRAIN_DIR = Bun.env.SPIKE_BRAIN_DIR ?? "/srv/brain"
const BRAIN_PLUGINS = ["task", "probe", "reset-tool"].map((name) => new URL(`./brain/plugins/${name}.ts`, import.meta.url).pathname)
// Losing one of these breaks the app (ticket 16). brain.probe stands in for them here.
const GUARDED = ["brain.task", "brain.lifecycle", "brain.oauth", "brain.secrets", "brain.probe"]
let guardOn = Bun.env.SPIKE_BRAIN_GUARD !== "0"
await Bun.$`mkdir -p ${BRAIN_DIR}`.quiet()

const SSH = ["ssh", "-T", "-o", "BatchMode=yes"]
const stats = makeStats()
// The snapshot store is a git dir with the Working copy as --work-tree, so it lives where git runs.
// Ticket 24: SPIKE_ROUTES=0 routes nothing, for a Brain with no Sandbox.
const router = makeRouter(
  Bun.env.SPIKE_ROUTES === "0"
    ? []
    : [
        { prefix: PROJECT, sandbox: SANDBOX },
        { prefix: `${Global.Path.data}/snapshot`, sandbox: SANDBOX },
      ],
)
console.log("[spike] routes", JSON.stringify(router.routes))

// The Brain's own spawner and filesystem, exactly as stock OpenCode builds them.
const local = await Effect.runPromise(Effect.provide(ChildProcessSpawner, LayerNode.compile(CrossSpawnSpawner.node)))
const localFs = await Effect.runPromise(Effect.provide(FileSystem.FileSystem, NodeFileSystem.layer))

const memo = <A>(make: (sandbox: string) => A) => {
  const cache = new Map<string, A>()
  return (sandbox: string) => {
    let value = cache.get(sandbox)
    if (value === undefined) cache.set(sandbox, (value = make(sandbox)))
    return value
  }
}

const processSpawner = memo((sandbox) => makeSandboxSpawner(local, sandbox, { stats, seam: "process" }))
const fileSpawner = memo((sandbox) => makeSandboxSpawner(local, sandbox, { stats, seam: "environment" }))

const bundle = await Bun.file(new URL("./dist/fs-agent.js", import.meta.url)).bytes()
const agentPath = `/tmp/oc-fs-agent-${Bun.hash(bundle).toString(16)}.js`
const agent = memo((sandbox) =>
  makeAgentClient({
    name: sandbox,
    argv: async () => {
      const started = performance.now()
      const upload = Bun.spawn([...SSH, sandbox, `test -f ${agentPath} || cat > ${agentPath}`], { stdin: bundle })
      if ((await upload.exited) !== 0) throw new Error(`could not upload the fs agent to ${sandbox}`)
      console.log(`[spike] fs agent on ${sandbox} ready in ${Math.round(performance.now() - started)} ms`)
      return [...SSH, sandbox, `export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"; exec node ${agentPath}`]
    },
  }),
)
const remoteFs = memo((sandbox): RemoteFileSystem => makeRemoteFileSystem(agent(sandbox), stats, "fsutil"))
const mirror = makePluginMirror({ router, stats })

const routedSpawner = makeRoutedSpawner(local, router, processSpawner)

// Ticket 23: `import { sandbox } from "@remote-opencode/sandbox"` in any plugin this process loads.
const pluginSpawner = memo((sandbox) => makeSandboxSpawner(local, sandbox, { stats, seam: "plugin" }))
const sandboxBackend = memo((sandbox) => makeSandboxBackend({ sandbox, agent: agent(sandbox), spawner: pluginSpawner(sandbox), stats }))
provideSandboxModule(makeSandboxModule({ router, backend: sandboxBackend }))
const guard = makePluginGuard()

const routes = createRoutes(
  {
    password,
    app: { name: "spike-seams", version: "2.0.29" },
    database: { path: `${dataHome}/opencode/opencode.db` },
    // fff is a native indexer of the Brain's disk. The watcher stays on: routed watches run on the Sandbox (watcher.ts).
    fs: { fff: false },
  },
  () => [`http://127.0.0.1:${PORT}`],
  [
    CrossSpawnSpawner.node.replace(Layer.succeed(ChildProcessSpawner, routedSpawner)),
    FSUtil.node.replace(routedFSUtilLayer({ local: localFs, router, remote: remoteFs, stats })),
    Environment.node.replace(routedEnvironmentNode({ router, fileSpawner })),
    // Not one of the three seams: a terminal on a routed cwd becomes `ssh -tt` (see pty.ts).
    routedPtyReplacement(router),
    // Project plugins: mirror `.opencode/` to the Brain before each activation (plugins.ts), and watch on the Sandbox.
    routedPluginSourceReplacement({ router, mirror, guard, brainGuarded: () => (guardOn ? GUARDED : []) }),
    Watcher.nativeNode.replace(routedWatcherLayer({ router, agent, stats })),
  ],
).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices))

const bootStarted = performance.now()
const runtime = ManagedRuntime.make(routes)
const context = (await runtime.runPromise(runtime.contextEffect as never)) as Context.Context<any>
console.log(`[spike] booted in ${Math.round(performance.now() - bootStarted)} ms`, JSON.stringify(stats.snapshot()))

const handler = HttpEffect.toWebHandlerWith(context as never)(Context.get(context, HttpRouter.HttpRouter).asHttpEffect() as never)
const authorization = `Basic ${btoa(`opencode:${password}`)}`
const authorized = (request: Request) => request.headers.get("authorization") === authorization

// Ticket 24: register the Brain plugins before anything boots a Location, then boot the Brain's RPC Location.
const brainLog = (scope: string, message: string, extra?: unknown) =>
  console.log(`[${scope}] ${new Date().toISOString()} ${message}${extra === undefined ? "" : ` ${JSON.stringify(extra)}`}`)
const sdkPlugins = Context.get(context, SdkPlugins.Service)
const sessions = Context.get(context, Session.Service)
const host: BrainHost = {
  serverVersion: SERVER_VERSION,
  brainDir: BRAIN_DIR,
  activeSessions: async () => [...(await runtime.runPromise(sessions.active))],
  log: brainLog,
}
const brain = makeBrainLoader({ host, register: (plugin) => runtime.runPromise(sdkPlugins.register(plugin)) })
for (const file of BRAIN_PLUGINS) await brain.load(file)
const brainBoot = performance.now()
const booted = await handler(new Request(`http://127.0.0.1:${PORT}/api/plugin`, { headers: { authorization, "x-opencode-directory": BRAIN_DIR } }))
brainLog("spike", `booted ${BRAIN_DIR}`, { status: booted.status, ms: Math.round(performance.now() - brainBoot) })
// Ticket 24: kill what a crashed server left running on each Sandbox before turns resume.
for (const sandbox of new Set(router.routes.map((route) => route.sandbox))) {
  const sweep = Bun.spawn([...SSH, sandbox, sweepLine()], { stdout: "pipe", stderr: "ignore" })
  const killed = (await new Response(sweep.stdout).text()).trim()
  brainLog("spike", `swept ${sandbox}`, { exit: await sweep.exited, killed })
}
runtime.runFork(Context.get(context, SessionRestart.Service).resumeSuspendedSessions)

// Ticket 05: SPIKE_HOST picks the bind address, to check whether the Sprite URL's proxy reaches 127.0.0.1.
Bun.serve({
  hostname: Bun.env.SPIKE_HOST ?? "127.0.0.1",
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.startsWith("/spike/")) {
      if (!authorized(request)) return new Response("unauthorized", { status: 401 })
      if (url.pathname === "/spike/stats") {
        const snapshot = stats.snapshot()
        if (request.method === "DELETE") stats.reset()
        return Response.json(snapshot)
      }
      if (url.pathname === "/spike/plugin-warnings") return Response.json(guard.snapshot())
      if (url.pathname === "/spike/brain") return Response.json({ loaded: brain.loaded(), guard: guardOn ? GUARDED : [] })
      if (url.pathname === "/spike/brain/load" && request.method === "POST") {
        // afterMs: load later, so no client connection (or Sprite exec) is open when it happens.
        const { file, afterMs } = (await request.json()) as { file: string; afterMs?: number }
        if (!afterMs) return Response.json(await brain.load(file))
        setTimeout(() => void brain.load(file), afterMs)
        return Response.json({ scheduled: true, file, afterMs })
      }
      if (url.pathname === "/spike/brain/guard" && request.method === "POST") {
        guardOn = Boolean(((await request.json()) as { on: boolean }).on)
        return Response.json({ guard: guardOn ? GUARDED : [] })
      }
      if (url.pathname === "/spike/recent") return Response.json(stats.recent.slice(-Number(url.searchParams.get("n") ?? 50)))
      return new Response("not found", { status: 404 })
    }
    return handler(request)
  },
})
console.log(`[spike] listening on http://127.0.0.1:${PORT}; ${PROJECT} -> ${SANDBOX}`)
