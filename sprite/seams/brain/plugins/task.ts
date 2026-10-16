/**
 * THROWAWAY SPIKE (ticket 24): a minimal guarded `brain.task`. Only the instance
 * at the Brain's RPC Location acts; it sees every Location's events. It holds the
 * Sprite Task `brain-turn` while any Session is busy.
 *
 * On start it rebuilds its state from `host.activeSessions()`, so a reloaded
 * instance finds a turn that is already running. TASK_UNLOAD picks what cleanup
 * does: "release" deletes the Task (the naive version), "keep" leaves it to the
 * next instance or to its expiry. The plugin registry closes the old instance
 * before it sets up the new one (plugin.ts `activate`), so "release" leaves a gap.
 */
import { Plugin } from "@opencode/plugin"
import { SERVER_VERSION, type BrainHost } from "../host"

export const serverVersion = SERVER_VERSION
const TASK_VERSION = "v1"
const TASK = "brain-turn"
const EXPIRE = "5m"
const HEARTBEAT_MS = 60_000
const SOCKET = Bun.env.SPIKE_TASK_SOCKET ?? "/.sprite/api.sock"
const UNLOAD = Bun.env.SPIKE_TASK_UNLOAD === "release" ? "release" : "keep"

async function task(method: "PUT" | "DELETE", log: (m: string, e?: unknown) => void) {
  if (!(await Bun.file(SOCKET).exists().catch(() => false)) && !(await socketAnswers())) {
    log(`task ${method} (no Sprite socket, logged only)`)
    return
  }
  const response = await fetch(`http://sprite/v1/tasks/${TASK}`, {
    method,
    unix: SOCKET,
    headers: { "content-type": "application/json" },
    body: method === "PUT" ? JSON.stringify({ expire: EXPIRE }) : undefined,
  } as RequestInit)
  if (!response.ok && !(method === "DELETE" && response.status === 404))
    throw new Error(`${method} /v1/tasks/${TASK}: ${response.status} ${await response.text()}`)
  log(`task ${method} ${response.status}`)
}

// Bun.file().exists() is false for a unix socket, so probe it with a request.
async function socketAnswers() {
  try {
    await fetch("http://sprite/v1/tasks", { unix: SOCKET } as RequestInit)
    return true
  } catch {
    return false
  }
}

export default (host: BrainHost) =>
  Plugin.define({
    id: "brain.task",
    setup: async (ctx) => {
      if (ctx.location.directory !== host.brainDir) return
      const instance = crypto.randomUUID().slice(0, 8)
      const log = (message: string, extra?: unknown) =>
        host.log("brain.task", message, { version: TASK_VERSION, instance, ...(extra as object) })
      const running = new Set(await host.activeSessions())
      let held = false
      log("setup", { busy: [...running], unload: UNLOAD })

      let chain = Promise.resolve()
      const sync = (refresh = false) =>
        (chain = chain
          .then(async () => {
            if (running.size > 0) {
              if (held && !refresh) return
              await task("PUT", log)
              if (!held) log("hold", { busy: [...running] })
              held = true
            } else if (held) {
              await task("DELETE", log)
              log("release")
              held = false
            }
          })
          .catch((error) => log("sync failed", { error: String(error) })))

      // A fresh instance owns the Task from here: refresh it if a turn is running.
      if (running.size > 0) await sync(true)

      const controller = new AbortController()
      void (async () => {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          const sessionID = (event as any).data?.sessionID as string | undefined
          if (!sessionID) continue
          if (event.type === "session.execution.started") {
            if (running.has(sessionID)) continue
            running.add(sessionID)
            log("busy", { sessionID, location: (event as any).location?.directory })
          } else if (event.type.startsWith("session.execution.") || event.type === "session.deleted") {
            if (!running.delete(sessionID)) continue
            log("idle", { sessionID })
          } else continue
          void sync()
        }
      })().catch((error) => {
        if (!controller.signal.aborted) log("event stream failed", { error: String(error) })
      })

      const heartbeat = setInterval(async () => {
        const active = new Set(await host.activeSessions())
        for (const id of running) if (!active.has(id)) running.delete(id)
        for (const id of active) running.add(id)
        void sync(true)
      }, HEARTBEAT_MS)

      return async () => {
        controller.abort()
        clearInterval(heartbeat)
        await chain
        log("cleanup", { held, busy: [...running] })
        if (held && UNLOAD === "release") await task("DELETE", log).catch((e) => log("release failed", { error: String(e) }))
      }
    },
  })
