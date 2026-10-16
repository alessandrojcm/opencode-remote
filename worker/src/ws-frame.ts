/**
 * THROWAWAY SPIKE (ticket 05): the client side of RFC 6455 framing, for a WebSocket the
 * Worker speaks over the Sprites TCP proxy. The proxy carries raw TCP, so the Worker is the
 * dev server's WebSocket client: it masks what it sends and unmasks nothing it receives.
 */
export const OP = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const

export type Frame = { fin: boolean; opcode: number; payload: Uint8Array }

export function encode(opcode: number, payload: Uint8Array, mask = crypto.getRandomValues(new Uint8Array(4))): Uint8Array {
  const length = payload.length
  const extra = length < 126 ? 0 : length < 65536 ? 2 : 8
  const out = new Uint8Array(2 + extra + 4 + length)
  out[0] = 0x80 | opcode
  if (extra === 0) out[1] = 0x80 | length
  else if (extra === 2) {
    out[1] = 0x80 | 126
    new DataView(out.buffer).setUint16(2, length)
  } else {
    out[1] = 0x80 | 127
    new DataView(out.buffer).setBigUint64(2, BigInt(length))
  }
  out.set(mask, 2 + extra)
  for (let i = 0; i < length; i++) out[2 + extra + 4 + i] = payload[i]! ^ mask[i % 4]!
  return out
}

/** Incremental decoder: push bytes, get whole frames back; keeps a partial frame between calls. */
export function decoder() {
  let buffer = new Uint8Array(0)
  return (chunk: Uint8Array): Frame[] => {
    const joined = new Uint8Array(buffer.length + chunk.length)
    joined.set(buffer)
    joined.set(chunk, buffer.length)
    buffer = joined
    const frames: Frame[] = []
    for (;;) {
      if (buffer.length < 2) break
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      const fin = (buffer[0]! & 0x80) !== 0
      const opcode = buffer[0]! & 0x0f
      const masked = (buffer[1]! & 0x80) !== 0
      let length = buffer[1]! & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) break
        length = view.getUint16(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) break
        length = Number(view.getBigUint64(2))
        offset = 10
      }
      const maskAt = offset
      if (masked) offset += 4
      if (buffer.length < offset + length) break
      const payload = buffer.slice(offset, offset + length)
      if (masked) for (let i = 0; i < length; i++) payload[i] = payload[i]! ^ buffer[maskAt + (i % 4)]!
      frames.push({ fin, opcode, payload })
      buffer = buffer.slice(offset + length)
    }
    return frames
  }
}
