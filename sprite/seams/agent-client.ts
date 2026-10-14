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

export interface AgentClient {
  readonly name: string
  readonly call: (op: string, args?: ReadonlyArray<unknown>) => Promise<unknown>
  readonly close: () => void
}

export function makeAgentClient(options: { name: string; argv: () => Promise<string[]> }): AgentClient {
  let process: Subprocess<"pipe", "pipe", "pipe"> | undefined
  let starting: Promise<Subprocess<"pipe", "pipe", "pipe">> | undefined
  let next = 0
  const pending = new Map<number, Pending>()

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
        const message = JSON.parse(line) as { id: number; ok: boolean; value?: unknown; error?: AgentFailure }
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
    return child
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
    call: async (op, args = []) => {
      const child = await ensure()
      const id = ++next
      return new Promise((resolve, reject) => {
        pending.set(id, { op, resolve, reject })
        child.stdin.write(JSON.stringify({ id, op, args }) + "\n")
        child.stdin.flush()
      })
    },
    close: () => {
      process?.stdin.end()
      process = undefined
    },
  }
}
