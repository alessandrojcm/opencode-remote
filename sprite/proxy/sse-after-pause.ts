/**
 * THROWAWAY SPIKE (ticket 05): the PWA coming back. Wait until the Brain has paused, then open
 * the event stream through the Worker and time the response headers and `server.connected`.
 *   bun sprite/proxy/sse-after-pause.ts [rounds=4] [extra pause s=0]   Env: T, K
 */
const W = "https://spike-05-proxy.me-a07.workers.dev"
const { T, K } = process.env as Record<string, string>
const rounds = Number(process.argv[2] ?? 4), extra = Number(process.argv[3] ?? 0)
async function status() {
  for (;;) {
    const d = ((await (await fetch("https://api.sprites.dev/v1/sprites/sbx-brain-05", { headers: { Authorization: `Bearer ${T}` } })).json()) as any).data
    if (d.last_running_at !== null || d.last_warming_at !== null) return d.status as string
    await Bun.sleep(300)
  }
}
const rows = []
for (let i = 0; i < rounds; i++) {
  while ((await status()) === "running") await Bun.sleep(2000)
  await Bun.sleep(extra * 1000)
  const before = await status()
  const t0 = performance.now()
  const ac = new AbortController()
  const r = await fetch(`${W}/api/oc/api/event`, { headers: { "x-spike-key": K!, accept: "text/event-stream" }, signal: ac.signal })
  const headersMs = Math.round(performance.now() - t0)
  const reader = r.body!.getReader()
  let text = ""
  while (!text.includes("server.connected")) text += new TextDecoder().decode((await reader.read()).value)
  const row = { before, http: r.status, headersMs, connectedMs: Math.round(performance.now() - t0), upstream: Number(r.headers.get("x-spike-upstream")), resolve: Number(r.headers.get("x-spike-resolve")) }
  console.error(JSON.stringify(row))
  rows.push(row)
  ac.abort()
  await Bun.sleep(1000)
}
console.log(JSON.stringify(rows, null, 1))
process.exit(0)
