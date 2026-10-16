/**
 * THROWAWAY SPIKE (ticket 05): reach a port on a Sandbox that its Sprite URL doesn't serve,
 * through the Sprites TCP proxy `wss://api.sprites.dev/v1/sprites/{name}/proxy`.
 *
 * The proxy is a raw TCP tunnel inside a WebSocket: one JSON init message
 * `{host, port}`, then bytes both ways. So the Worker writes HTTP/1.x itself:
 * - plain requests go out as HTTP/1.0, so the dev server answers without chunking and closes;
 * - a WebSocket upgrade goes out as HTTP/1.1, and after the 101 the Worker frames
 *   messages itself (ws-frame.ts) between the browser's socket and the tunnel.
 */
import { OP, decoder, encode } from "./ws-frame"

const HOP = new Set(["cookie", "authorization", "x-spike-key", "connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host", "content-length"])
// Logs every tunnel message and close to `wrangler tail`.
const DEBUG = false
const enc = new TextEncoder()
const dec = new TextDecoder()

export type Timing = { tunnelMs: number; firstByteMs: number }

async function openTunnel(token: string, sprite: string, port: number): Promise<WebSocket> {
  const response = await fetch(`https://api.sprites.dev/v1/sprites/${sprite}/proxy`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
  })
  const ws = response.webSocket
  if (!ws) throw new Error(`TCP proxy refused: ${response.status} ${await response.text()}`)
  ws.binaryType = "arraybuffer"
  ws.accept()
  if (DEBUG) {
    ws.addEventListener("message", (e) => console.log(JSON.stringify({ tunnel: sprite, port, message: typeof e.data === "string" ? e.data.slice(0, 200) : (e.data as ArrayBuffer).byteLength })))
    ws.addEventListener("close", (e) => console.log(JSON.stringify({ tunnel: sprite, port, close: e.code, reason: e.reason })))
  }
  ws.send(JSON.stringify({ host: "localhost", port }))
  return ws
}

function headerBlock(start: string, headers: Headers, extra: Record<string, string>) {
  let block = `${start}\r\n`
  for (const [k, v] of Object.entries(extra)) block += `${k}: ${v}\r\n`
  headers.forEach((value, key) => {
    if (!HOP.has(key) && !(key in extra) && !key.startsWith("cf-") && !key.startsWith("sec-websocket")) block += `${key}: ${value}\r\n`
  })
  return enc.encode(block + "\r\n")
}

function indexOfCrlf2(bytes: Uint8Array) {
  for (let i = 3; i < bytes.length; i++)
    if (bytes[i - 3] === 13 && bytes[i - 2] === 10 && bytes[i - 1] === 13 && bytes[i] === 10) return i + 1
  return -1
}

function parseHead(text: string) {
  const [statusLine, ...lines] = text.split("\r\n")
  const status = Number(statusLine!.split(" ")[1])
  const headers = new Headers()
  for (const line of lines) {
    const colon = line.indexOf(":")
    if (colon > 0) {
      const key = line.slice(0, colon).trim().toLowerCase()
      if (!HOP.has(key)) headers.append(key, line.slice(colon + 1).trim())
    }
  }
  return { status, headers }
}

const bytesOf = (data: unknown) => (typeof data === "string" ? null : new Uint8Array(data as ArrayBuffer))

/**
 * Body framing for an HTTP/1.1 response. The proxy doesn't pass the dev server's TCP close on
 * as a WebSocket close, so the end of a body must come from Content-Length or chunking.
 * Returns the body bytes in `chunk` and whether the body is complete.
 */
export function bodyFramer(headers: Headers) {
  const length = headers.get("content-length")
  if (length !== null) {
    let left = Number(length)
    return (chunk: Uint8Array) => {
      const take = chunk.slice(0, left)
      left -= take.length
      return { body: [take], done: left <= 0 }
    }
  }
  if (!/chunked/i.test(headers.get("transfer-encoding") ?? "")) return (chunk: Uint8Array) => ({ body: [chunk], done: false })
  let buffer = new Uint8Array(0)
  let need = -1 // bytes left in the current chunk; -1 = reading a size line
  let finished = false
  return (chunk: Uint8Array) => {
    const joined = new Uint8Array(buffer.length + chunk.length)
    joined.set(buffer)
    joined.set(chunk, buffer.length)
    buffer = joined
    const body: Uint8Array[] = []
    while (!finished) {
      if (need < 0) {
        let i = 1
        while (i < buffer.length && !(buffer[i - 1] === 13 && buffer[i] === 10)) i++
        if (i >= buffer.length) break
        need = parseInt(dec.decode(buffer.slice(0, i - 1)), 16)
        buffer = buffer.slice(i + 1)
        if (need === 0) finished = true
      } else {
        if (buffer.length < need + 2) {
          if (buffer.length > 0 && buffer.length <= need) {
            body.push(buffer)
            need -= buffer.length
            buffer = new Uint8Array(0)
          }
          break
        }
        body.push(buffer.slice(0, need))
        buffer = buffer.slice(need + 2)
        need = -1
      }
    }
    return { body, done: finished }
  }
}

/** Plain HTTP through the tunnel; the response body streams as the tunnel delivers it. */
export async function tunnelFetch(token: string, sprite: string, port: number, request: Request, path: string, timing: Timing): Promise<Response> {
  const started = Date.now()
  const ws = await openTunnel(token, sprite, port)
  timing.tunnelMs = Date.now() - started
  const body = request.method !== "GET" && request.method !== "HEAD" && request.body ? new Uint8Array(await request.arrayBuffer()) : new Uint8Array(0)
  const extra: Record<string, string> = { host: `localhost:${port}`, connection: "close", "accept-encoding": "identity" }
  if (body.length) extra["content-length"] = String(body.length)
  ws.send(headerBlock(`${request.method} ${path} HTTP/1.1`, request.headers, extra))
  if (body.length) ws.send(body)

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  return new Promise<Response>((resolve, reject) => {
    let head: Uint8Array | null = new Uint8Array(0)
    let frame: ReturnType<typeof bodyFramer> | null = null
    const feed = (bytes: Uint8Array) => {
      const { body, done } = frame!(bytes)
      for (const part of body) if (part.length) void writer.write(part)
      if (done) {
        void writer.close()
        ws.close()
      }
    }
    ws.addEventListener("message", (event) => {
      const bytes = bytesOf(event.data)
      if (!bytes) return // the proxy's {"status":"connected"} text message
      if (head === null) return feed(bytes)
      const joined = new Uint8Array(head.length + bytes.length)
      joined.set(head)
      joined.set(bytes, head.length)
      const end = indexOfCrlf2(joined)
      if (end < 0) return void (head = joined)
      head = null
      timing.firstByteMs = Date.now() - started
      const raw = dec.decode(joined.slice(0, end))
      const { status, headers } = parseHead(raw)
      const nullBody = status === 204 || status === 304 || request.method === "HEAD"
      frame = nullBody ? () => ({ body: [], done: true }) : bodyFramer(rawHeaders(raw))
      resolve(new Response(nullBody ? null : readable, { status, headers }))
      feed(joined.slice(end))
    })
    ws.addEventListener("close", () => {
      if (head !== null) reject(new Error("tunnel closed before a response"))
      void writer.close().catch(() => {})
    })
    ws.addEventListener("error", () => reject(new Error("tunnel error")))
  })
}

// The response's own headers, hop-by-hop ones included, for body framing.
function rawHeaders(raw: string) {
  const headers = new Headers()
  for (const line of raw.split("\r\n").slice(1)) {
    const colon = line.indexOf(":")
    if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
  }
  return headers
}

/** A WebSocket upgrade through the tunnel: the Worker is the dev server's WebSocket client. */
export async function tunnelWebSocket(token: string, sprite: string, port: number, request: Request, path: string): Promise<Response> {
  const ws = await openTunnel(token, sprite, port)
  const protocol = request.headers.get("sec-websocket-protocol")
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  const extra: Record<string, string> = {
    host: `localhost:${port}`,
    upgrade: "websocket",
    connection: "Upgrade",
    "sec-websocket-key": key,
    "sec-websocket-version": "13",
  }
  if (protocol) extra["sec-websocket-protocol"] = protocol
  ws.send(headerBlock(`GET ${path} HTTP/1.1`, request.headers, extra))

  const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
  return new Promise<Response>((resolve, reject) => {
    let head: Uint8Array | null = new Uint8Array(0)
    const frames = decoder()
    let message: Uint8Array[] = []
    let messageOp = OP.text as number
    const deliver = (bytes: Uint8Array) => {
      for (const frame of frames(bytes)) {
        if (frame.opcode === OP.ping) ws.send(encode(OP.pong, frame.payload))
        else if (frame.opcode === OP.close) {
          const code = frame.payload.length >= 2 ? (frame.payload[0]! << 8) | frame.payload[1]! : 1000
          server.close(code === 1005 || code === 1006 ? 1000 : code, "dev server closed")
          ws.close()
        } else if (frame.opcode === OP.text || frame.opcode === OP.binary || frame.opcode === OP.continuation) {
          if (frame.opcode !== OP.continuation) messageOp = frame.opcode
          message.push(frame.payload)
          if (!frame.fin) continue
          const total = message.reduce((n, part) => n + part.length, 0)
          const whole = new Uint8Array(total)
          let at = 0
          for (const part of message) whole.set(part, (at += part.length) - part.length)
          message = []
          server.send(messageOp === OP.text ? dec.decode(whole) : whole)
        }
      }
    }
    ws.addEventListener("message", (event) => {
      const bytes = bytesOf(event.data)
      if (!bytes) return
      if (head === null) return deliver(bytes)
      const joined = new Uint8Array(head.length + bytes.length)
      joined.set(head)
      joined.set(bytes, head.length)
      const end = indexOfCrlf2(joined)
      if (end < 0) return void (head = joined)
      head = null
      const { status, headers } = parseHead(dec.decode(joined.slice(0, end)))
      if (status !== 101) {
        ws.close()
        return resolve(new Response(`dev server answered ${status} to the upgrade`, { status: 502 }))
      }
      server.binaryType = "arraybuffer"
      server.accept()
      server.addEventListener("message", (event) => {
        const data = event.data
        ws.send(typeof data === "string" ? encode(OP.text, enc.encode(data)) : encode(OP.binary, new Uint8Array(data as ArrayBuffer)))
      })
      server.addEventListener("close", (event) => {
        const code = new Uint8Array([event.code >> 8, event.code & 0xff])
        try {
          ws.send(encode(OP.close, code))
        } catch {}
        ws.close()
      })
      const chosen = headers.get("sec-websocket-protocol")
      resolve(new Response(null, { status: 101, webSocket: client, headers: chosen ? { "sec-websocket-protocol": chosen } : {} }))
      if (joined.length > end) deliver(joined.slice(end))
    })
    ws.addEventListener("close", () => {
      if (head !== null) reject(new Error("tunnel closed before the upgrade answer"))
      else
        try {
          server.close(1000, "tunnel closed")
        } catch {}
    })
    ws.addEventListener("error", () => reject(new Error("tunnel error")))
  })
}

/** Debug: open a tunnel, send one HTTP/1.0 GET, and report every message for `ms`. */
export async function tunnelDebug(token: string, sprite: string, port: number, path: string, ms: number, request: Request) {
  const events: unknown[] = []
  const t0 = Date.now()
  const response = await fetch(`https://api.sprites.dev/v1/sprites/${sprite}/proxy`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
  })
  events.push({ at: Date.now() - t0, upgrade: response.status, ws: Boolean(response.webSocket) })
  const ws = response.webSocket
  if (!ws) return events
  ws.binaryType = "arraybuffer"
  ws.accept()
  ws.addEventListener("message", (e) =>
    events.push({ at: Date.now() - t0, data: typeof e.data === "string" ? e.data : dec.decode(e.data as ArrayBuffer).slice(0, 120), type: typeof e.data }),
  )
  ws.addEventListener("close", (e) => events.push({ at: Date.now() - t0, close: e.code }))
  ws.send(JSON.stringify({ host: "localhost", port }))
  const block = headerBlock(`GET ${path} HTTP/1.0`, request.headers, { host: `localhost:${port}`, connection: "close" })
  events.push({ sent: dec.decode(block) })
  ws.send(block)
  await new Promise((r) => setTimeout(r, ms))
  return events
}
