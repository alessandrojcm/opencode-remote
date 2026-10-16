/**
 * THROWAWAY SPIKE (ticket 05): is SSE through the Worker unbuffered?
 *
 * Opens OpenCode's event stream twice at once, directly on the Brain's Sprite URL and
 * through the Worker, runs one turn, and compares when each event arrives on each path.
 * Then (QUIET_S > 0) it leaves both streams open with no turn and logs heartbeats,
 * stream ends and the Brain's Sprites status, to see whether an open stream keeps the
 * Brain awake and what a client sees when it pauses.
 *
 * Env: T (sbx- token), P (OpenCode password), K (spike key), QUIET_S (default 0).
 * Run: bun sprite/proxy/measure-sse.ts > result.json  (progress goes to stderr)
 */
const WORKER = "https://spike-05-proxy.me-a07.workers.dev"
const BRAIN = "https://sbx-brain-05-xmsi.sprites.app"
const PROJECT = "/home/sprite/spike-05/project"
const { T, P, K } = process.env as Record<string, string>
const QUIET_S = Number(process.env.QUIET_S ?? 0)
const authToken = btoa(`opencode:${P!.trim()}`)

type Arrival = { at: number; id?: string; type: string }
const t0 = performance.now()
const now = () => Math.round(performance.now() - t0)
const say = (...a: unknown[]) => console.error(String(now()).padStart(7), ...a)

function subscribe(name: string, url: string, headers: Record<string, string>) {
  const arrivals: Arrival[] = []
  const meta = { name, requestAt: now(), headersAt: -1, firstEventAt: -1, ends: [] as number[] }
  const run = async () => {
    for (;;) {
      const started = now()
      try {
        const r = await fetch(url, { headers: { accept: "text/event-stream", ...headers } })
        meta.headersAt = meta.headersAt < 0 ? now() - started : meta.headersAt
        say(name, "stream", r.status, "headers after", now() - started, "ms")
        const reader = r.body!.getReader()
        const dec = new TextDecoder()
        let buf = ""
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          let i
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i)
            buf = buf.slice(i + 2)
            if (block.startsWith(":")) {
              arrivals.push({ at: now(), type: "heartbeat" })
              continue
            }
            const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("\n")
            const ev = JSON.parse(data) as { id: string; type: string }
            if (meta.firstEventAt < 0) meta.firstEventAt = now() - started
            arrivals.push({ at: now(), id: ev.id, type: ev.type })
          }
        }
        meta.ends.push(now())
        say(name, "stream ended; reconnecting")
      } catch (error) {
        meta.ends.push(now())
        say(name, "stream error", String(error))
      }
      await Bun.sleep(1000)
    }
  }
  void run()
  return { arrivals, meta }
}

async function viaWorker(method: string, path: string, body?: unknown) {
  const r = await fetch(`${WORKER}/api/oc${path}`, {
    method,
    headers: { "x-spike-key": K!, "content-type": "application/json", "x-opencode-directory": PROJECT },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return (await r.json()) as any
}

async function brainStatus() {
  const r = await fetch("https://api.sprites.dev/v1/sprites/sbx-brain-05", { headers: { Authorization: `Bearer ${T}` } })
  const d = ((await r.json()) as any).data
  return `${d.status} running_at=${d.last_running_at} warming_at=${d.last_warming_at}`
}

const direct = subscribe("direct", `${BRAIN}/api/event?auth_token=${authToken}`, { authorization: `Bearer ${T}` })
const worker = subscribe("worker", `${WORKER}/api/oc/api/event`, { "x-spike-key": K! })
while (direct.meta.firstEventAt < 0 || worker.meta.firstEventAt < 0) await Bun.sleep(50)
say("both connected", { direct: direct.meta, worker: worker.meta })

const session = (await viaWorker("POST", "/api/session", {
  location: { directory: PROJECT },
  title: "spike 05 sse",
  permissions: [{ action: "*", resource: "*", effect: "allow" }],
})).data ?? {}
await viaWorker("POST", `/api/session/${session.id}/model`, { model: { providerID: "opencode", id: "mimo-v2.6-flash-free" } })
const turnAt = now()
await viaWorker("POST", `/api/session/${session.id}/prompt`, { text: "Write the numbers 1 to 80, one per line, then the word done." })
say("prompt sent", session.id)
const idle = () => direct.arrivals.some((a) => a.at > turnAt && /^session\.execution\.(succeeded|failed|interrupted)$/.test(a.type))
for (let i = 0; i < 1200 && !idle(); i++) await Bun.sleep(100)
await Bun.sleep(1500)

// Pair events by ID; delta = worker arrival - direct arrival.
const directAt = new Map(direct.arrivals.filter((a) => a.id).map((a) => [a.id!, a.at]))
const pairs = worker.arrivals.filter((a) => a.id && directAt.has(a.id) && a.at > turnAt).map((a) => ({ type: a.type, d: a.at - directAt.get(a.id!)! }))
const deltas = pairs.map((p) => p.d).sort((a, b) => a - b)
const q = (f: number) => deltas[Math.min(deltas.length - 1, Math.floor(f * deltas.length))]
const missing = [...directAt.keys()].filter((id) => direct.arrivals.find((a) => a.id === id)!.type !== "server.connected").filter((id) => !worker.arrivals.some((a) => a.id === id)).length
const span = (arr: Arrival[]) => {
  const turn = arr.filter((a) => a.at > turnAt && a.id)
  const types: Record<string, number> = {}
  for (const a of turn) types[a.type] = (types[a.type] ?? 0) + 1
  return { events: turn.length, firstAt: turn[0]?.at, lastAt: turn.at(-1)?.at, types }
}
const result: Record<string, unknown> = {
  firstEvent: { direct: direct.meta.firstEventAt, worker: worker.meta.firstEventAt },
  headers: { direct: direct.meta.headersAt, worker: worker.meta.headersAt },
  turn: { direct: span(direct.arrivals), worker: span(worker.arrivals), paired: pairs.length, missingOnWorker: missing },
  workerMinusDirectMs: { min: deltas[0], p50: q(0.5), p90: q(0.9), p99: q(0.99), max: deltas.at(-1) },
}
say("turn", JSON.stringify(result))

if (QUIET_S > 0) {
  say("quiet period", QUIET_S, "s; Brain", await brainStatus())
  const quietStart = now()
  let last = ""
  while (now() - quietStart < QUIET_S * 1000) {
    const s = await brainStatus()
    if (s !== last) say("Brain", s)
    last = s
    await Bun.sleep(5000)
  }
  const beats = (arr: Arrival[]) => arr.filter((a) => a.at > quietStart && a.type === "heartbeat").map((a) => a.at)
  const gaps = (b: number[]) => b.slice(1).map((x, i) => x - b[i]!)
  result.quiet = {
    seconds: QUIET_S,
    direct: { heartbeats: beats(direct.arrivals).length, gaps: gaps(beats(direct.arrivals)), ends: direct.meta.ends.filter((e) => e > quietStart) },
    worker: { heartbeats: beats(worker.arrivals).length, gaps: gaps(beats(worker.arrivals)), ends: worker.meta.ends.filter((e) => e > quietStart) },
    brainAtEnd: await brainStatus(),
  }
}
console.log(JSON.stringify(result, null, 1))
process.exit(0)
