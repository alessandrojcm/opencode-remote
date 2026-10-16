/**
 * THROWAWAY SPIKE (ticket 05): first-response latency through the Worker for a paused
 * (warm or cold) and a running Brain and Sandbox.
 *
 * For each round: wait until the Sprite has paused (Sprites API status `warm`/`cold`, which
 * doesn't wake it), wait `gap` more seconds, then time one request through the Worker and a
 * second one straight after (the running baseline). The Brain and the Sandbox run as two
 * independent loops; Sandbox rounds alternate between its Sprite URL (/p) and the TCP proxy (/t).
 *
 *   bun sprite/proxy/measure-wake.ts [gaps...]   (default gaps: 0 30 120 600 1800)
 * Env: T, K (with-secrets.sh). Prints a JSON array on stdout; progress on stderr.
 */
const WORKER = "https://spike-05-proxy.me-a07.workers.dev"
const { T, K } = process.env as Record<string, string>
const gaps = process.argv.slice(2).map(Number)
if (gaps.length === 0) gaps.push(0, 30, 120, 600, 1800)
const results: unknown[] = []

async function status(sprite: string) {
  for (;;) {
    const r = await fetch(`https://api.sprites.dev/v1/sprites/${sprite}`, { headers: { Authorization: `Bearer ${T}` } })
    const d = ((await r.json()) as any).data
    if (d.last_running_at !== null || d.last_warming_at !== null) return d as { status: string; last_warming_at: string | null }
    await Bun.sleep(300)
  }
}

async function timed(path: string) {
  const started = performance.now()
  const r = await fetch(WORKER + path, { headers: { "x-spike-key": K! } })
  const headersMs = Math.round(performance.now() - started)
  await r.arrayBuffer()
  const timings = Object.fromEntries([...r.headers].filter(([k]) => k.startsWith("x-spike-")).map(([k, v]) => [k.slice(8), Number(v)]))
  return { http: r.status, ms: headersMs, totalMs: Math.round(performance.now() - started), ...timings }
}

async function loop(sprite: string, paths: string[]) {
  for (const [i, gap] of gaps.entries()) {
    const path = paths[i % paths.length]!
    let s = await status(sprite)
    const waitStart = Date.now()
    while (s.status === "running" && Date.now() - waitStart < 600_000) {
      await Bun.sleep(2000)
      s = await status(sprite)
    }
    const pausedFor = s.last_warming_at ? Math.round((Date.now() - Date.parse(s.last_warming_at)) / 1000) : null
    if (gap > 0) await Bun.sleep(gap * 1000)
    const before = await status(sprite)
    const wake = await timed(path)
    const running = await timed(path)
    const row = { sprite, path, gap, before: before.status, pausedS: (pausedFor ?? 0) + gap, wake, running, at: new Date().toISOString() }
    results.push(row)
    console.error(JSON.stringify(row))
  }
}

await Promise.all([
  loop("sbx-brain-05", ["/api/oc/api/info"]),
  loop("sbx-05-app", ["/p/demo/__echo", "/t/demo/__echo"]),
])
console.log(JSON.stringify(results, null, 1))
process.exit(0)
