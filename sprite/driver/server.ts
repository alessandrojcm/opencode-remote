/**
 * THROWAWAY SPIKE (ticket 19): the thinnest OpenCode server that can host a
 * Workspace driver. It does what EmbeddedHost (packages/sdk/src/internal/host.ts)
 * does, but with createRoutes (password auth) and a real listener:
 *   routes = createRoutes(options, urls, [WorkspaceDriver registry with "sprites"])
 *   Bun.serve({ fetch: web handler over the routes' HttpRouter })
 * plus one spike route, POST /spike/session, because a Session placed in a
 * Workspace can't be created over HTTP (Location.PublicRef omits workspaceID).
 *
 * Run on the Brain with its own XDG dirs so it shares nothing with the stock
 * `opencode serve`:
 *   XDG_DATA_HOME=~/spike-xdg/data XDG_CONFIG_HOME=~/spike-xdg/config \
 *   XDG_STATE_HOME=~/spike-xdg/state XDG_CACHE_HOME=~/spike-xdg/cache \
 *   SPIKE_PASSWORD=... bun server.ts
 */
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import { HttpEffect, HttpRouter } from "effect/http"
import { NodeHttpServer } from "@effect/platform-node"
import { createRoutes } from "@opencode/server/routes"
import { WorkspaceDriver } from "@opencode/core/workspace/driver"
import { Workspace } from "@opencode/core/workspace"
import { Session } from "@opencode/core/session"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { spritesDriver } from "./driver"
import { traces } from "./spawner"

const PORT = Number(Bun.env.SPIKE_PORT ?? 8090)
const password = Bun.env.SPIKE_PASSWORD
if (!password) throw new Error("SPIKE_PASSWORD is required")
const dataHome = Bun.env.XDG_DATA_HOME
if (!dataHome?.includes("spike")) throw new Error("set XDG_DATA_HOME to a spike directory first")

const routes = createRoutes(
  {
    password,
    app: { name: "spike-driver", version: "2.0.29" },
    database: { path: `${dataHome}/opencode/opencode.db` },
  },
  () => [`http://127.0.0.1:${PORT}`],
  [WorkspaceDriver.node.replace(WorkspaceDriver.registryNode({ sprites: spritesDriver }))],
).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices))

const runtime = ManagedRuntime.make(routes)
const context = (await runtime.runPromise(runtime.contextEffect as never)) as Context.Context<any>
runtime.runFork(Context.get(context, SessionRestart.Service).resumeSuspendedSessions)

const handler = HttpEffect.toWebHandlerWith(context as never)(Context.get(context, HttpRouter.HttpRouter).asHttpEffect() as never)
const workspaces = Context.get(context, Workspace.Service)
const sessions = Context.get(context, Session.Service)

let workspaceID: string | undefined
async function placedSession(directory: string) {
  if (!workspaceID) {
    workspaceID = await runtime.runPromise(workspaces.create({ provider: "sprites" }) as never)
    await runtime.runPromise(workspaces.provision(workspaceID as never) as never)
  }
  const info: any = await runtime.runPromise(
    sessions.create({
      location: { directory, workspaceID },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    } as never) as never,
  )
  return { sessionID: info.id, workspaceID, location: info.location }
}

const authorized = (request: Request) => request.headers.get("authorization") === `Basic ${btoa(`opencode:${password}`)}`

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.startsWith("/spike/")) {
      if (!authorized(request)) return new Response("unauthorized", { status: 401 })
      if (url.pathname === "/spike/session" && request.method === "POST") {
        const { directory } = (await request.json()) as { directory: string }
        return Response.json(await placedSession(directory))
      }
      if (url.pathname === "/spike/traces") return Response.json(traces.slice(-Number(url.searchParams.get("n") ?? 50)))
      return new Response("not found", { status: 404 })
    }
    return handler(request)
  },
})
console.log(`[spike] listening on http://127.0.0.1:${PORT}`)
