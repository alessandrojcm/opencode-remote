import { describe, expect, test } from "bun:test"
import { check } from "./allowlist"
import { OP, decoder, encode } from "./ws-frame"

describe("allowlist", () => {
  test("allows the PWA's routes and denies the rest by default", () => {
    expect(check("GET", "/api/event", null)).toEqual({ ok: true, id: "event.subscribe" })
    expect(check("GET", "/api/session/active", "/srv/brain")).toEqual({ ok: true, id: "session.active" })
    expect(check("GET", "/api/session/ses_1", "/srv/brain")).toEqual({ ok: true, id: "session.get" })
    expect(check("GET", "/api/fs/read/src/a.ts", "/projects/o/r")).toEqual({ ok: true, id: "fs.read" })
    expect(check("GET", "/api/credential", null)).toMatchObject({ ok: false, status: 404 })
    expect(check("PATCH", "/api/experimental/config", null)).toMatchObject({ ok: false, status: 404 })
    expect(check("GET", "/api/not-a-route", null)).toMatchObject({ ok: false, status: 404 })
  })
  test("checks the directory's shape", () => {
    expect(check("GET", "/api/session", "/etc")).toMatchObject({ ok: false, status: 403 })
    expect(check("GET", "/api/session", "/projects/o/r/../../etc")).toMatchObject({ ok: false, status: 403 })
  })
  test("plugin RPC only for listed methods, only at /srv/brain", () => {
    expect(check("POST", "/api/rpc/brain.probe/whoami", "/srv/brain")).toEqual({ ok: true, id: "rpc.call" })
    expect(check("POST", "/api/rpc/brain.probe/whoami", "/projects/o/r")).toMatchObject({ ok: false, status: 403 })
    expect(check("POST", "/api/rpc/brain.secrets/list", "/srv/brain")).toMatchObject({ ok: false, status: 404 })
  })
  test("terminals and shell are allowed now that they run on the Sandbox", () => {
    expect(check("GET", "/api/pty/pty_1/connect", "/projects/o/r")).toEqual({ ok: true, id: "pty.connect" })
    expect(check("POST", "/api/session/ses_1/shell", "/projects/o/r")).toEqual({ ok: true, id: "session.shell" })
  })
})

describe("ws-frame", () => {
  test("round-trips masked frames of every length class, split across chunks", () => {
    const decode = decoder()
    const sizes = [0, 5, 125, 126, 70000]
    const wire = sizes.map((n) => encode(OP.binary, new Uint8Array(n).map((_, i) => i % 251)))
    const all = new Uint8Array(wire.reduce((n, w) => n + w.length, 0))
    let at = 0
    for (const w of wire) all.set(w, (at += w.length) - w.length)
    const frames = [] as ReturnType<typeof decode>
    for (let i = 0; i < all.length; i += 1000) frames.push(...decode(all.slice(i, i + 1000)))
    expect(frames.map((f) => f.payload.length)).toEqual(sizes)
    expect(frames[4]!.payload[69999]).toBe(69999 % 251)
    expect(frames.every((f) => f.fin && f.opcode === OP.binary)).toBe(true)
  })
  test("decodes an unmasked server text frame", () => {
    const frame = new Uint8Array([0x81, 2, 0x68, 0x69])
    expect(new TextDecoder().decode(decoder()(frame)[0]!.payload)).toBe("hi")
  })
})

describe("bodyFramer", () => {
  const { bodyFramer } = require("./tunnel") as typeof import("./tunnel")
  const bytes = (s: string) => new TextEncoder().encode(s)
  const text = (parts: Uint8Array[]) => parts.map((p) => new TextDecoder().decode(p)).join("")
  test("stops at Content-Length", () => {
    const frame = bodyFramer(new Headers({ "content-length": "5" }))
    expect(frame(bytes("he")).done).toBe(false)
    const last = frame(bytes("lloEXTRA"))
    expect(text(last.body)).toBe("llo")
    expect(last.done).toBe(true)
  })
  test("decodes chunks split anywhere", () => {
    const frame = bodyFramer(new Headers({ "transfer-encoding": "chunked" }))
    const wire = "5\r\nhello\r\nb\r\n, chunked!!\r\n0\r\n\r\n"
    const out: Uint8Array[] = []
    let done = false
    for (const c of wire.match(/.{1,3}/gs)!) {
      const r = frame(bytes(c))
      out.push(...r.body)
      done = r.done
    }
    expect(text(out)).toBe("hello, chunked!!")
    expect(done).toBe(true)
  })
})
