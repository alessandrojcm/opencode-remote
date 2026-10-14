/**
 * THROWAWAY SPIKE (ticket 22): the one routing rule every seam shares.
 * A path under a routed prefix belongs to that prefix's Sandbox; everything
 * else stays on the Brain. A process goes where its working directory is, and
 * git also goes where `-C`, `--git-dir`, `--work-tree` or GIT_DIR point.
 */
import path from "node:path"
import type { ChildProcess } from "effect/process"

export interface Route {
  readonly prefix: string
  readonly sandbox: string
}

export interface Router {
  readonly routes: ReadonlyArray<Route>
  readonly sandboxFor: (value: string | undefined) => string | undefined
  readonly commandSandbox: (command: ChildProcess.Command) => string | undefined
}

const GIT_PATH_FLAGS = new Set(["-C", "--git-dir", "--work-tree"])
const GIT_PATH_ENV = ["GIT_DIR", "GIT_WORK_TREE"]

export function makeRouter(routes: ReadonlyArray<Route>): Router {
  const normalised = routes
    .map((route) => ({ ...route, prefix: path.posix.resolve(route.prefix) }))
    // Longest prefix first, so a nested route wins over its parent.
    .toSorted((a, b) => b.prefix.length - a.prefix.length)

  const sandboxFor = (value: string | undefined) => {
    if (!value || !path.posix.isAbsolute(value)) return undefined
    const target = path.posix.resolve(value)
    return normalised.find((route) => target === route.prefix || target.startsWith(route.prefix + "/"))?.sandbox
  }

  const gitSandbox = (command: ChildProcess.StandardCommand) => {
    if (path.basename(command.command) !== "git") return undefined
    const args = command.args
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (GIT_PATH_FLAGS.has(arg)) {
        const found = sandboxFor(args[index + 1])
        if (found) return found
        continue
      }
      const equals = arg.indexOf("=")
      if (equals > 0 && GIT_PATH_FLAGS.has(arg.slice(0, equals))) {
        const found = sandboxFor(arg.slice(equals + 1))
        if (found) return found
      }
    }
    for (const key of GIT_PATH_ENV) {
      const found = sandboxFor(command.options.env?.[key])
      if (found) return found
    }
    return undefined
  }

  const commandSandbox = (command: ChildProcess.Command): string | undefined => {
    if (command._tag === "PipedCommand") return commandSandbox(command.left)
    return sandboxFor(command.options.cwd) ?? gitSandbox(command)
  }

  return { routes: normalised, sandboxFor, commandSandbox }
}
