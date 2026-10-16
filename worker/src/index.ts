/**
 * THROWAWAY SPIKE (ticket 05): the Control plane's proxy, without sign-in.
 *
 *   /login?key=…        sets the throwaway shared-secret cookie (sign-in is ticket 06)
 *   /api/oc/<path>      allowlisted OpenCode routes -> the Brain's Sprite URL, SSE and WebSockets streamed
 *   /p/<project>/<path> a Project's preview -> its Sandbox's Sprite URL (the dev server keeps the /p/<project>/ base)
 *   /t/<project>/<path> the same Project's second dev server -> the Sprites TCP proxy (tunnel.ts)
 *   /spike/sprite/<n>   the Sprites API status of a Sprite (does not wake it)
 *
 * The Sprites token and OpenCode's password stay here. The Sprite URL takes the token as
 * `Authorization: Bearer` and strips that header before the app sees it, so OpenCode's
 * password goes as its `auth_token` query parameter instead of a second Authorization header.
 * Every response from a Sprite route carries `x-spike-*` timings (ms) for the measurements.
 */
import { check } from "./allowlist"
import { tunnelDebug, tunnelFetch, tunnelWebSocket, type Timing } from "./tunnel"

const COOKIE = "spike05"
const SPRITES_API = "https://api.sprites.dev"
// Never forwarded to a Sprite: our cookie and key, and anything the browser says about auth.
const STRIP = ["cookie", "authorization", "x-spike-key"]

type Preview = { sprite: string; tcpPort: number }

async function sha256(text: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))
}

async function keyMatches(given: string | null | undefined, expected: string) {
  if (!given) return false
  const [a, b] = await Promise.all([sha256(given), sha256(expected)])
  return crypto.subtle.timingSafeEqual(a, b)
}

function cookieValue(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? ""
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=")
    if (k === name) return decodeURIComponent(v.join("="))
  }
  return null
}

// A cache of name -> Sprite URL, not request state: the URL is fixed for a Sprite's life.
const spriteUrls = new Map<string, { url: string; at: number }>()

async function spriteUrl(env: Env, name: string): Promise<string> {
  const hit = spriteUrls.get(name)
  if (hit && Date.now() - hit.at < 300_000) return hit.url
  const response = await fetch(`${SPRITES_API}/v1/sprites/${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${env.SPRITE_TOKEN}` },
  })
  if (!response.ok) throw new Error(`Sprites API ${response.status} for ${name}`)
  const body = (await response.json()) as { url?: string; data?: { url?: string } }
  const url = body.url ?? body.data?.url
  if (!url) throw new Error(`no url for ${name}`)
  spriteUrls.set(name, { url, at: Date.now() })
  return url
}

function forwardHeaders(request: Request, env: Env) {
  const headers = new Headers(request.headers)
  for (const name of STRIP) headers.delete(name)
  headers.set("authorization", `Bearer ${env.SPRITE_TOKEN}`)
  return headers
}

function withTimings(response: Response, timings: Record<string, number>) {
  if (response.status === 101) return response // a WebSocket response's headers are fixed
  const out = new Response(response.body, response)
  for (const [k, v] of Object.entries(timings)) out.headers.set(`x-spike-${k}`, String(v))
  out.headers.set("access-control-expose-headers", Object.keys(timings).map((k) => `x-spike-${k}`).join(", "))
  return out
}

/** Relay to a Sprite URL, streaming both ways. A 302 to sprites.dev means the token was refused. */
async function relay(request: Request, env: Env, sprite: string, path: string, search: string) {
  const t0 = Date.now()
  const base = await spriteUrl(env, sprite)
  const t1 = Date.now()
  const upgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket"
  const upstream = await fetch(base + path + search, {
    method: request.method,
    headers: forwardHeaders(request, env),
    body: upgrade || request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  })
  const t2 = Date.now()
  if (upstream.status === 302 && upstream.headers.get("location")?.includes("sprites.dev"))
    return Response.json({ error: `the Sprite URL refused the token for ${sprite}` }, { status: 502 })
  return withTimings(upstream, { resolve: t1 - t0, upstream: t2 - t1 })
}

async function opencode(request: Request, env: Env, url: URL) {
  const path = url.pathname.slice("/api/oc".length) || "/"
  const directory = request.headers.get("x-opencode-directory") ?? url.searchParams.get("directory")
  const verdict = check(request.method, path, directory)
  if (!verdict.ok) {
    console.log(JSON.stringify({ denied: `${request.method} ${path}`, reason: verdict.reason }))
    return Response.json({ error: verdict.reason }, { status: verdict.status })
  }
  // OpenCode's own password, the second lock behind the Worker (see the header comment).
  const search = new URLSearchParams(url.search)
  search.set("auth_token", btoa(`opencode:${env.OPENCODE_PASSWORD}`))
  return relay(request, env, env.BRAIN_SPRITE, path, `?${search}`)
}

async function preview(request: Request, env: Env, url: URL, kind: "p" | "t") {
  const project = url.pathname.split("/")[2] ?? ""
  const target = (env.PREVIEWS as Record<string, Preview>)[project]
  if (!target) return new Response(`no preview for ${project}`, { status: 404 })
  // The dev server is configured with this prefix as its base, so the path goes through unchanged.
  if (kind === "p") return relay(request, env, target.sprite, url.pathname, url.search)
  if (url.searchParams.has("tunneldebug"))
    return Response.json(await tunnelDebug(env.SPRITE_TOKEN, target.sprite, target.tcpPort, url.pathname, 3000, request))
  if (request.headers.get("upgrade")?.toLowerCase() === "websocket")
    return tunnelWebSocket(env.SPRITE_TOKEN, target.sprite, target.tcpPort, request, url.pathname + url.search)
  const timing: Timing = { tunnelMs: 0, firstByteMs: 0 }
  const response = await tunnelFetch(env.SPRITE_TOKEN, target.sprite, target.tcpPort, request, url.pathname + url.search, timing)
  return withTimings(response, { tunnel: timing.tunnelMs, firstbyte: timing.firstByteMs })
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === "/login") {
      if (!(await keyMatches(url.searchParams.get("key"), env.SPIKE_KEY))) return new Response("wrong key", { status: 403 })
      return new Response(null, {
        status: 303,
        headers: {
          location: "/",
          "set-cookie": `${COOKIE}=${encodeURIComponent(env.SPIKE_KEY)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`,
        },
      })
    }
    const key = request.headers.get("x-spike-key") ?? cookieValue(request, COOKIE)
    if (!(await keyMatches(key, env.SPIKE_KEY))) return new Response("unauthorized", { status: 401 })
    // Upgrades and state changes must come from this origin (durable-runners 19's Origin check).
    const origin = request.headers.get("origin")
    if (origin && origin !== url.origin) return new Response("bad origin", { status: 403 })

    try {
      if (url.pathname.startsWith("/api/oc/")) return await opencode(request, env, url)
      if (url.pathname.startsWith("/p/")) return await preview(request, env, url, "p")
      if (url.pathname.startsWith("/t/")) return await preview(request, env, url, "t")
      if (url.pathname.startsWith("/spike/sprite/")) {
        const name = url.pathname.split("/")[3] ?? ""
        const response = await fetch(`${SPRITES_API}/v1/sprites/${encodeURIComponent(name)}`, {
          headers: { Authorization: `Bearer ${env.SPRITE_TOKEN}` },
        })
        const body = (await response.json()) as { data?: Record<string, unknown> } & Record<string, unknown>
        const d = body.data ?? body
        return Response.json({ status: d.status, last_running_at: d.last_running_at, last_warming_at: d.last_warming_at })
      }
    } catch (error) {
      console.log(JSON.stringify({ error: String(error), path: url.pathname }))
      return Response.json({ error: String(error) }, { status: 502 })
    }
    return new Response("not found", { status: 404 })
  },
} satisfies ExportedHandler<Env>
