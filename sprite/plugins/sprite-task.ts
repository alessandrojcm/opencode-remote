// Holds a Sprite Task while any OpenCode Session is running a turn that is not
// waiting on the User, so the Sprite does not pause (and drop the model stream)
// mid-turn. Releases the Task once every Session is idle or waiting on the User.
//
// Global OpenCode V2 plugin with no dependencies: copy it to
// ~/.config/opencode/plugins/sprite-task.ts on the Sprite.
//
// State comes from the event stream (the plugin context has no session.active):
// - running: `session.execution.started` until `session.execution.succeeded`,
//   `.failed` or `.interrupted`. A step or inbox delivery also counts as
//   running, in case the plugin loaded after the turn started (restart
//   recovery resumes turns before plugins for that Project have loaded).
// - waiting on the User: `permission.asked` until `permission.replied`, and
//   `form.created` (questions) until `form.replied` or `form.cancelled`. A
//   Session waiting on the User blocks its ancestors too, because a parent
//   waiting on a blocked subagent is not doing work.
// The heartbeat re-evaluates every minute, refreshes the Task, and reconciles
// against `session.get` (time.idle) and `permission.list`, so a missed event
// cannot hold the Sprite awake for long.
//
// If OpenCode dies while holding the Task, nothing refreshes it and the Sprite
// is free to pause once it expires (at most EXPIRE later).

const SOCKET = "/.sprite/api.sock"
const TASK = "opencode-turn"
const EXPIRE = "5m"
const HEARTBEAT_MS = 60_000
const DEBOUNCE_MS = 250
const OFF = `${Bun.env.HOME}/.config/opencode/sprite-task.off`

type Ctx = any
type Event = { type: string; data?: any }

interface State {
  version: number
  contexts: Set<Ctx>
  running: Map<string, number> // sessionID -> when we first saw it running
  waiting: Map<string, Set<string>> // sessionID -> pending permission/form IDs
  parents: Map<string, string | undefined>
  held: boolean
  heartbeat?: ReturnType<typeof setInterval>
  debounce?: ReturnType<typeof setTimeout>
  evaluating?: Promise<void>
  again: boolean
  lastType?: string
  repeats: number
}

// Every Project gets its own plugin instance, but there is one Sprite and one
// Task, so all instances share one state and the first live instance leads.
// Bump VERSION when State changes shape: a hot reload keeps globalThis.
const VERSION = 2
const KEY = Symbol.for("sprite-task.state")
const previous = (globalThis as any)[KEY]
if (previous && previous.version !== VERSION) {
  clearInterval(previous.heartbeat)
  clearTimeout(previous.debounce)
  ;(globalThis as any)[KEY] = undefined
}
const state: State = ((globalThis as any)[KEY] ??= {
  version: VERSION,
  contexts: new Set(),
  running: new Map(),
  waiting: new Map(),
  parents: new Map(),
  held: false,
  again: false,
  repeats: 0,
})

function log(message: string, extra?: unknown) {
  console.log(`[sprite-task] ${new Date().toISOString()} ${message}${extra === undefined ? "" : ` ${JSON.stringify(extra)}`}`)
}

function leader(): Ctx | undefined {
  return state.contexts.values().next().value
}

async function task(method: "PUT" | "DELETE") {
  const response = await fetch(`http://sprite/v1/tasks/${TASK}`, {
    method,
    unix: SOCKET,
    headers: { "content-type": "application/json" },
    body: method === "PUT" ? JSON.stringify({ expire: EXPIRE }) : undefined,
  } as RequestInit)
  if (response.ok || (method === "DELETE" && response.status === 404)) return
  throw new Error(`${method} /v1/tasks/${TASK}: ${response.status} ${await response.text()}`)
}

function markRunning(sessionID: string) {
  if (!state.running.has(sessionID)) state.running.set(sessionID, Date.now())
}

function finish(sessionID: string) {
  state.running.delete(sessionID)
  state.waiting.delete(sessionID)
}

function wait(sessionID: string, requestID: string) {
  const pending = state.waiting.get(sessionID) ?? new Set<string>()
  pending.add(requestID)
  state.waiting.set(sessionID, pending)
}

function answer(sessionID: string, requestID: string) {
  const pending = state.waiting.get(sessionID)
  if (!pending) return
  pending.delete(requestID)
  if (pending.size === 0) state.waiting.delete(sessionID)
}

// Returns true when the event can change whether the Task should be held.
function apply(event: Event) {
  const data = event.data ?? {}
  const sessionID: string | undefined = data.sessionID
  switch (event.type) {
    case "session.created":
      if (sessionID) state.parents.set(sessionID, data.parentID)
      return false
    case "session.execution.started":
    case "session.inbox.delivered":
    case "session.step.started":
      if (!sessionID) return false
      if (state.running.has(sessionID)) return false
      markRunning(sessionID)
      return true
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted":
    case "session.deleted":
      if (sessionID) finish(sessionID)
      return true
    case "permission.asked":
      if (sessionID && data.id) wait(sessionID, data.id)
      return true
    case "permission.replied":
      if (sessionID && data.requestID) answer(sessionID, data.requestID)
      return true
    case "form.created":
      if (data.form?.sessionID && data.form?.id) wait(data.form.sessionID, data.form.id)
      return true
    case "form.replied":
    case "form.cancelled":
      if (sessionID && data.id) answer(sessionID, data.id)
      return true
    default:
      return false
  }
}

async function parentOf(ctx: Ctx, sessionID: string) {
  if (state.parents.has(sessionID)) return state.parents.get(sessionID)
  const info = await ctx.session.get({ sessionID }).catch(() => undefined)
  state.parents.set(sessionID, info?.parentID)
  return info?.parentID as string | undefined
}

function epoch(value: unknown) {
  if (typeof value === "number") return value
  if (typeof value === "string") return Date.parse(value)
  return Number.NaN
}

// Drops Sessions whose end event we missed, and permissions answered elsewhere.
async function reconcile(ctx: Ctx) {
  for (const [sessionID, since] of state.running) {
    const info = await ctx.session.get({ sessionID }).catch(() => undefined)
    if (info && epoch(info.time?.idle) >= since) finish(sessionID)
  }
  for (const sessionID of state.waiting.keys()) {
    const pending = await ctx.permission.list({ sessionID }).catch(() => undefined)
    if (!Array.isArray(pending)) continue
    const open = new Set(pending.map((request: any) => request.id))
    for (const id of state.waiting.get(sessionID) ?? []) if (id.startsWith("per") && !open.has(id)) answer(sessionID, id)
  }
}

async function evaluateOnce(heartbeat: boolean) {
  const ctx = leader()
  if (!ctx) return
  if (heartbeat) await reconcile(ctx)
  // POC switch: with this file present the plugin traces events but never holds.
  if (await Bun.file(OFF).exists()) {
    if (state.held) await task("DELETE")
    state.held = false
    return
  }
  const blocked = new Set<string>()
  for (const sessionID of state.waiting.keys()) {
    let current: string | undefined = sessionID
    while (current && !blocked.has(current)) {
      blocked.add(current)
      current = await parentOf(ctx, current)
    }
  }
  const working = [...state.running.keys()].filter((sessionID) => !blocked.has(sessionID))
  if (working.length > 0) {
    if (!state.held || heartbeat) await task("PUT")
    if (!state.held) log("hold", { working, waiting: [...state.waiting.keys()] })
    state.held = true
    return
  }
  if (!state.held) return
  await task("DELETE")
  log("release", { running: [...state.running.keys()], waiting: [...state.waiting.keys()] })
  state.held = false
}

// Serialise evaluations; a request during one schedules exactly one more.
function evaluate(heartbeat = false): Promise<void> {
  if (state.evaluating) {
    state.again = true
    return state.evaluating
  }
  state.evaluating = evaluateOnce(heartbeat)
    .catch((error) => log("evaluate failed", { error: String(error) }))
    .finally(() => {
      state.evaluating = undefined
      if (state.again) {
        state.again = false
        void evaluate()
      }
    })
  return state.evaluating
}

function schedule() {
  clearTimeout(state.debounce)
  state.debounce = setTimeout(() => void evaluate(), DEBOUNCE_MS)
}

// Event trace for the POC: one line per event type change, with repeat counts,
// so the service log shows which events bracket a turn.
function trace(event: Event) {
  if (event.type === state.lastType) {
    state.repeats += 1
    return
  }
  if (state.repeats > 0) log(`event ${state.lastType} x${state.repeats + 1}`)
  state.lastType = event.type
  state.repeats = 0
  if (event.type === "session.retry.scheduled" || event.type === "session.step.failed" || event.type === "session.execution.failed") {
    log(`event ${event.type}`, JSON.stringify(event.data ?? {}).slice(0, 400))
    return
  }
  log(`event ${event.type}`, event.data?.sessionID ? { sessionID: event.data.sessionID } : undefined)
}

export default {
  id: "sprite-task",
  setup(ctx: Ctx) {
    state.contexts.add(ctx)
    log("loaded", { directory: ctx.location?.directory, instances: state.contexts.size })
    if (!state.heartbeat) state.heartbeat = setInterval(() => void evaluate(true), HEARTBEAT_MS)

    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        if (ctx !== leader()) continue
        trace(event)
        if (apply(event)) schedule()
      }
    })().catch((error) => {
      if (!controller.signal.aborted) log("event stream failed", { error: String(error) })
    })

    return async () => {
      controller.abort()
      state.contexts.delete(ctx)
      if (state.contexts.size > 0) return
      clearInterval(state.heartbeat)
      clearTimeout(state.debounce)
      state.heartbeat = undefined
      if (!state.held) return
      await task("DELETE").catch((error) => log("release on unload failed", { error: String(error) }))
      state.held = false
      log("release on unload")
    }
  },
}
