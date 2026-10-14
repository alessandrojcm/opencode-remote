/**
 * THROWAWAY SPIKE (ticket 20): a thin OpenCode server whose database is a
 * shared libSQL database (self-hosted sqld or Turso Cloud) instead of a file.
 * Run several of these, each with its own XDG dirs, against one database URL
 * to see whether OpenCode tolerates other writers.
 *
 *   createRoutes(options, urls, [Database.node.replace(Database.configuredClient(libsql))])
 *   Bun.serve({ fetch: web handler over the routes' HttpRouter })
 *
 * Env: SPIKE_NAME, SPIKE_PORT, SPIKE_PASSWORD, SPIKE_DB_URL, SPIKE_DB_TOKEN?,
 *      SPIKE_PERSIST_EVENTS=1 to keep event payloads (stock serve does not).
 * GET /spike/db → round-trip counters for the libSQL client since the last reset.
 */
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import { HttpEffect, HttpRouter } from "effect/http"
import { NodeHttpServer } from "@effect/platform-node"
import { LibsqlClient } from "@effect/sql-libsql"
import { SqlClient } from "effect/sql"
import { createClient, type Client, type Transaction } from "@libsql/client"
import { createRoutes } from "@opencode/server/routes"
import { Database } from "@opencode/core/database/database"
import { SessionRestart } from "@opencode/core/session/execution/restart"

const NAME = Bun.env.SPIKE_NAME ?? "spike"
const PORT = Number(Bun.env.SPIKE_PORT ?? 8091)
const password = Bun.env.SPIKE_PASSWORD
if (!password) throw new Error("SPIKE_PASSWORD is required")
const url = Bun.env.SPIKE_DB_URL
if (!url) throw new Error("SPIKE_DB_URL is required")
if (!Bun.env.XDG_DATA_HOME?.includes("spike")) throw new Error("set XDG_DATA_HOME to a spike directory first")

// Count every round trip the libSQL SDK makes, so a turn's database cost is visible.
// SPIKE_DB_DELAY_MS adds a fixed delay per round trip to simulate a remote database.
const DELAY = Number(Bun.env.SPIKE_DB_DELAY_MS ?? 0)
const stats = { statements: 0, transactions: 0, txStatements: 0, ms: 0, errors: 0, slowest: 0 }
async function timed<T>(fn: () => Promise<T>, onTx = false): Promise<T> {
  const started = performance.now()
  try {
    if (DELAY) await Bun.sleep(DELAY)
    return await fn()
  } catch (error) {
    stats.errors++
    console.error(`[${NAME}] libsql error`, String(error))
    throw error
  } finally {
    const ms = performance.now() - started
    stats.ms += ms
    stats.slowest = Math.max(stats.slowest, ms)
    if (onTx) stats.txStatements++
    else stats.statements++
  }
}
function wrapTx(tx: Transaction): Transaction {
  return new Proxy(tx, {
    get(target, key) {
      const value = (target as any)[key]
      if (key === "execute" || key === "commit" || key === "rollback")
        return (...args: any[]) => timed(() => value.apply(target, args), true)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}
// sqld rejects the tuning PRAGMAs OpenCode issues on Bun (`supportsTuningPragmas` is
// fixed per runtime by the `#sqlite` import condition), so answer them locally.
const TUNING = /^\s*PRAGMA\s+(journal_mode|synchronous|busy_timeout|cache_size|wal_checkpoint)\b/i
const empty = { rows: [], columns: [], columnTypes: [], rowsAffected: 0, lastInsertRowid: undefined, toJSON: () => ({}) }
const sqlOf = (args: any[]) => (typeof args[0] === "string" ? args[0] : args[0]?.sql) as string
const sdk: Client = createClient({ url, authToken: Bun.env.SPIKE_DB_TOKEN })
const counted: Client = new Proxy(sdk, {
  get(target, key) {
    const value = (target as any)[key]
    if (key === "execute")
      return (...args: any[]) => (TUNING.test(sqlOf(args)) ? Promise.resolve(empty) : timed(() => value.apply(target, args)))
    if (key === "transaction")
      return async (...args: any[]) => {
        stats.transactions++
        return wrapTx(await timed(() => value.apply(target, args), true))
      }
    return typeof value === "function" ? value.bind(target) : value
  },
})

// OpenCode's drizzle session issues BEGIN/COMMIT on a reserved connection unless the
// client says it manages transactions natively. Over libSQL's remote protocol each
// execute may be its own stream, so route transactions through libSQL's interactive
// `transaction("write")` (LibsqlClient.withTransaction) instead.
const libsql = Layer.effect(
  SqlClient.SqlClient,
  Effect.gen(function* () {
    const client = yield* SqlClient.SqlClient
    return Object.assign(Object.create(client), client, { transactionStatements: false as const })
  }),
).pipe(Layer.provide(LibsqlClient.layer({ liveClient: counted } as any)))

const routes = createRoutes(
  {
    password,
    app: { name: `spike-${NAME}`, version: "2.0.29" },
    events: Bun.env.SPIKE_PERSIST_EVENTS === "1" ? { persist: true } : undefined,
  },
  () => [`http://127.0.0.1:${PORT}`],
  [Database.node.replace(Database.configuredClient(libsql as any))],
).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices))

const bootStarted = performance.now()
const runtime = ManagedRuntime.make(routes)
const context = (await runtime.runPromise(runtime.contextEffect as never)) as Context.Context<any>
console.log(`[${NAME}] booted in ${Math.round(performance.now() - bootStarted)} ms`, JSON.stringify(stats))
runtime.runFork(Context.get(context, SessionRestart.Service).resumeSuspendedSessions)

const handler = HttpEffect.toWebHandlerWith(context as never)(Context.get(context, HttpRouter.HttpRouter).asHttpEffect() as never)
const authorized = (request: Request) => request.headers.get("authorization") === `Basic ${btoa(`opencode:${password}`)}`

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/spike/db") {
      if (!authorized(request)) return new Response("unauthorized", { status: 401 })
      const snapshot = { name: NAME, ...stats, ms: Math.round(stats.ms) }
      if (request.method === "DELETE") Object.assign(stats, { statements: 0, transactions: 0, txStatements: 0, ms: 0, errors: 0, slowest: 0 })
      return Response.json(snapshot)
    }
    return handler(request)
  },
})
console.log(`[${NAME}] listening on http://127.0.0.1:${PORT} → ${url}`)
