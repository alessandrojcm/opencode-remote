// THROWAWAY SPIKE (ticket 05): open Vite's HMR socket through the Worker, then stay idle; logs open, messages and close.
// bun sprite/proxy/hmr-idle.ts /p/demo/  (env K; MS = how long to hold, default 12 s)
const [prefix] = process.argv.slice(2)
const W = "https://spike-05-proxy.me-a07.workers.dev"
const headers = { "x-spike-key": process.env.K!, origin: W }
const client = await (await fetch(`${W}${prefix}@vite/client`, { headers })).text()
const token = /const wsToken = "([^"]+)"/.exec(client)![1]
const t0 = Date.now()
const ws = new WebSocket(`${W.replace("https", "wss")}${prefix}?token=${token}`, { headers, protocols: ["vite-hmr"] } as any)
ws.onopen = () => console.log(prefix, "open", Date.now() - t0, "ms, protocol", ws.protocol)
ws.onmessage = (e) => console.log(prefix, "msg", Date.now() - t0, String(e.data).slice(0, 160))
ws.onclose = (e) => { console.log(prefix, "close", e.code, e.reason, "after", Date.now() - t0, "ms"); process.exit(0) }
ws.onerror = (e: any) => console.log(prefix, "error", e.message ?? e)
setTimeout(() => process.exit(0), Number(process.env.MS ?? 12000))
