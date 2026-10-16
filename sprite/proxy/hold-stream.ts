/**
 * THROWAWAY SPIKE (ticket 05): hold one stream open through the Worker and watch a Sprite.
 * Logs every event, heartbeat and stream end with the Sprite's status (Sprites API, which
 * doesn't wake it), to see whether an open stream keeps the Sprite awake and what the
 * client sees across a pause.
 *
 *   bun sprite/proxy/hold-stream.ts <worker path> <sprite> <seconds> [reconnect=1]
 *   e.g. /p/demo/__sse?every=0 sbx-05-app 180
 * Env: T, K (with-secrets.sh). Prints a JSON summary on stdout.
 */
const WORKER = "https://spike-05-proxy.me-a07.workers.dev"
const [path, sprite, seconds, reconnect = "1"] = process.argv.slice(2) as [string, string, string, string?]
const { T, K } = process.env as Record<string, string>
const t0 = Date.now()
const at = () => Math.round((Date.now() - t0) / 100) / 10
const log: unknown[] = []
const say = (entry: Record<string, unknown>) => {
  const e = { t: at(), ...entry }
  log.push(e)
  console.error(JSON.stringify(e))
}

async function status() {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`https://api.sprites.dev/v1/sprites/${sprite}`, { headers: { Authorization: `Bearer ${T}` } })
    const d = ((await r.json()) as any).data
    // Responses with both timestamps null report "cold" while the Sprite runs; skip them.
    if (d.last_running_at !== null || d.last_warming_at !== null) return `${d.status} warming_at=${d.last_warming_at}`
    await Bun.sleep(300)
  }
  return "unknown"
}

let stop = false
async function stream() {
  while (!stop) {
    const started = Date.now()
    try {
      const r = await fetch(WORKER + path, { headers: { "x-spike-key": K!, accept: "text/event-stream" } })
      say({ open: r.status, ms: Date.now() - started })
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
          say(block.startsWith(":") ? { heartbeat: true } : { event: block.slice(0, 100) })
        }
      }
      say({ end: "stream ended" })
    } catch (error) {
      say({ end: String(error) })
    }
    if (reconnect !== "1") return
    await Bun.sleep(1000)
  }
}

void stream()
let last = ""
while (at() < Number(seconds)) {
  const s = await status()
  if (s !== last) say({ sprite: s })
  last = s
  await Bun.sleep(3000)
}
stop = true
console.log(JSON.stringify({ path, sprite, seconds: Number(seconds), log }, null, 1))
process.exit(0)
