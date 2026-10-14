/**
 * THROWAWAY SPIKE (ticket 22): the Pty seam. Stock Pty spawns with bun-pty on
 * the Brain, and a missing cwd silently falls back to $HOME. This decorates
 * Pty.node (same deps) so a terminal whose cwd is routed becomes
 * `ssh -tt <sandbox> 'cd <cwd> && exec <shell> -l'` inside the same bun-pty.
 */
import os from "node:os"
import { Effect, Layer } from "effect"
import { Pty } from "@opencode/core/pty"
import { Location } from "@opencode/core/location"
import type { Router } from "./route"
import { shq } from "./spawner"

export function remotePtyInput(input: Pty.CreateInput, cwd: string, sandbox: string): Pty.CreateInput {
  const exports = Object.entries(input.env ?? {}).map(([key, value]) => `${key}=${shq(value)}`)
  const program = input.command ? [input.command, ...(input.args ?? [])].map(shq).join(" ") : '"${SHELL:-bash}" -l'
  const line = `export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"; cd -- ${shq(cwd)} && exec ${exports.length ? `env ${exports.join(" ")} ` : ""}${program}`
  return {
    title: input.title,
    command: "ssh",
    args: ["-tt", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", sandbox, line],
    cwd: os.homedir(),
  }
}

export function routedPtyReplacement(router: Router) {
  return Pty.node.replace(
    Pty.node.mapLayer(
      (layer) =>
        Layer.effect(
          Pty.Service,
          Effect.gen(function* () {
            const pty = yield* Pty.Service
            const location = yield* Location.Service
            return Pty.Service.of({
              ...pty,
              create: (input) => {
                const cwd = input.cwd || location.directory
                const sandbox = router.sandboxFor(cwd)
                return sandbox ? pty.create(remotePtyInput(input, cwd, sandbox)) : pty.create(input)
              },
            })
          }),
        ).pipe(Layer.provide(layer)) as never,
    ),
  )
}
