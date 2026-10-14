/**
 * THROWAWAY SPIKE (ticket 22): the Brain side of fs-agent.ts. One long-lived
 * process per Sandbox, started lazily and restarted if it dies; requests are
 * multiplexed over its stdin/stdout by id.
 */
import type { Subprocess } from "bun"

export interface AgentFailure {
  readonly code: string
  readonly syscall?: string
  readonly path?: string
  readonly message: string
}

export class AgentCallError extends Error {
  readonly code: string
  readonly syscall?: string
  readonly path?: string
  constructor(readonly op: string, failure: AgentFailure) {
    super(failure.message)
    this.code = failure.code
    this.syscall = failure.syscall
    this.path = failure.path
  }
}

interface Pending {
  readonly op: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: unknown) => void
}

export interface AgentEvent {
  readonly path?: string
  readonly type?: string
  readonly error?: string
}

export interface AgentClient {
  readonly name: string
  readonly call: (op: string, args?: ReadonlyArray<unknown>) => Promise<unknown>
  /** A `watch` that survives agent restarts: it is re-registered on every new agent process. */
  readonly watch: (target: string, options: Record<string, unknown>, onEvent: (event: AgentEvent) => void) => Promise<() => Promise<void>>
  readonly close: () => void
}

export function makeAgentClient(options: { name: string; argv: () => Promise<string[]> }): AgentClient {
  let process: Subprocess<"pipe", "pipe", "pipe"> | undefined
  let starting: Promise<Subprocess<"pipe", "pipe", "pipe">> | undefined
  let next = 0
  const pending = new Map<number, Pending>()
  const watches = new Map<string, { target: string; options: Record<string, unknown>; onEvent: (event: AgentEvent) => void }>()

  const fail = (error: Error) => {
    for (const item of pending.values()) item.reject(error)
    pending.clear()
  }

  const read = async (child: Subprocess<"pipe", "pipe", "pipe">) => {
    const decoder = new TextDecoder()
    let buffer = ""
    const reader = child.stdout.getReader()
    while (true) {
      const { value: chunk, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(chunk, { stream: true })
      let newline: number
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (!line.trim()) continue
        const message = JSON.parse(line) as { id: number; ok: boolean; value?: unknown; error?: AgentFailure; event?: string }
        if (message.event !== undefined) {
          watches.get(message.event)?.onEvent(message as unknown as AgentEvent)
          continue
        }
        const item = pending.get(message.id)
        if (!item) continue
        pending.delete(message.id)
        if (message.ok) item.resolve(message.value)
        else item.reject(new AgentCallError(item.op, message.error!))
      }
    }
  }

  const start = async () => {
    const argv = await options.argv()
    const child = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
    child.exited.then(async (code) => {
      if (process === child) process = undefined
      const stderr = await new Response(child.stderr).text().catch(() => "")
      console.error(`[agent ${options.name}] exited ${code}${stderr ? `: ${stderr.trim().slice(0, 500)}` : ""}`)
      fail(new Error(`fs agent ${options.name} exited with code ${code}`))
    })
    void read(child)
    process = child
    // A new agent has no watches yet: re-register every live one.
    for (const [id, watch] of watches) send(child, "watch", [id, watch.target, watch.options]).catch(() => {})
    return child
  }

  const send = (child: Subprocess<"pipe", "pipe", "pipe">, op: string, args: ReadonlyArray<unknown>) => {
    const id = ++next
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { op, resolve, reject })
      child.stdin.write(JSON.stringify({ id, op, args }) + "\n")
      child.stdin.flush()
    })
  }

  const ensure = () => {
    if (process) return Promise.resolve(process)
    starting ??= start().finally(() => {
      starting = undefined
    })
    return starting
  }

  return {
    name: options.name,
    call: async (op, args = []) => send(await ensure(), op, args),
    watch: async (target, watchOptions, onEvent) => {
      const id = crypto.randomUUID()
      const child = await ensure()
      watches.set(id, { target, options: watchOptions, onEvent })
      try {
        await send(child, "watch", [id, target, watchOptions])
      } catch (error) {
        watches.delete(id)
        throw error
      }
      return async () => {
        watches.delete(id)
        if (process) await send(process, "unwatch", [id]).catch(() => {})
      }
    },
    close: () => {
      process?.stdin.end()
      process = undefined
    },
  }
}
