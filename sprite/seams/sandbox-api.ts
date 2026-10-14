/**
 * THROWAWAY SPIKE (ticket 23): the routed implementation of
 * `@remote-opencode/sandbox`, and its delivery to plugins.
 *
 * Plugin code runs in the Brain's process, and the V2 plugin API has no file or
 * process API, so a plugin that works on its Project has to say so: it imports
 * `sandbox` from `@remote-opencode/sandbox` and calls it with
 * `ctx.location.directory`. Under stock OpenCode that import resolves to the
 * published package (local `node:fs` and `child_process`, `remote: false`).
 * Under this server `provideSandboxModule` registers a Bun virtual module with
 * the same name, which wins over any installed copy:
 *
 *   files     -> the Sandbox's fs agent (agent-client.ts), one JSON request each
 *   processes -> ticket 19's `ssh <sandbox> '…'` spawner (spawner.ts)
 *   routing   -> the server's one Router (route.ts): each path, and each exec's
 *                cwd, goes where it lives; unrouted paths use the local backend
 */
import os from "node:os"
import { Effect, Exit, Scope, Stream } from "effect"
import * as ChildProcess from "effect/process/ChildProcess"
import type * as Spawner from "effect/process/ChildProcessSpawner"
import * as PlatformError from "effect/PlatformError"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"
import { AgentCallError, type AgentClient } from "./agent-client"
import type { Router } from "./route"
import type { Stats } from "./stats"
import { createSandbox, localBackend, type Backend } from "./sandbox/core.js"
import type { Entry, ExecOptions, Execution, Sandbox, Stat } from "./sandbox/index.js"

export const MODULE_NAME = "@remote-opencode/sandbox"

/** The agent's errno failure, rethrown as node would throw it (`code`, `syscall`, `path`). */
const nodeError = (error: unknown) => {
  if (!(error instanceof AgentCallError)) return error
  return Object.assign(new Error(`${error.code}: ${error.message}`), { code: error.code, syscall: error.syscall, path: error.path })
}

const AGENT_TYPES: Record<string, Stat["type"]> = { File: "file", Directory: "directory", SymbolicLink: "symlink" }

const toStream = (input: NonNullable<ExecOptions["stdin"]>): Stream.Stream<Uint8Array, PlatformError.PlatformError> =>
  input instanceof ReadableStream
    ? Stream.fromReadableStream({
        evaluate: () => input,
        onError: (cause) => PlatformError.systemError({ _tag: "Unknown", module: "Sandbox", method: "exec", cause }),
      })
    : Stream.make(typeof input === "string" ? new TextEncoder().encode(input) : input)

/** An effect ChildProcessSpawner process as the module's web-stream Execution. */
export function execWith(spawner: Spawner.ChildProcessSpawner["Service"], argv: readonly string[], options: ExecOptions & { cwd: string }): Execution {
  const scope = Effect.runSync(Scope.make())
  const command = ChildProcess.make(argv[0]!, argv.slice(1), {
    cwd: options.cwd,
    env: options.env,
    extendEnv: true,
    stdin: options.stdin === undefined ? "ignore" : toStream(options.stdin),
  })
  const handle = Effect.runPromise(Scope.provide(scope)(spawner.spawn(command)))
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void))
  // The handle's streams are lazy; pull them only once someone reads.
  const lazy = (pick: (h: Spawner.ChildProcessHandle) => Stream.Stream<Uint8Array, PlatformError.PlatformError>) => {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        reader ??= Stream.toReadableStream(pick(await handle)).getReader()
        const { value, done } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      },
      cancel: (reason) => reader?.cancel(reason),
    })
  }
  const exited = handle
    .then((h) =>
      Effect.runPromise(
        h.exitCode.pipe(
          Effect.map(Number),
          // A killed process fails exitCode; report it as a shell would (128 + signal).
          Effect.catch((error) => {
            const signal = /signal: '(\w+)'/.exec(`${error.message} ${String((error as { cause?: unknown }).cause)}`)?.[1]
            const number = signal ? os.constants.signals[signal as keyof typeof os.constants.signals] : undefined
            return number === undefined ? Effect.fail(error) : Effect.succeed(128 + number)
          }),
        ),
      ),
    )
    .finally(close)
  let killed = false
  const kill = (signal = "SIGTERM") => {
    if (killed) return
    killed = true
    void handle.then((h) => Effect.runPromise(h.kill({ killSignal: signal as ChildProcess.Signal }))).catch(() => {})
  }
  options.signal?.addEventListener("abort", () => kill(), { once: true })
  return { stdout: lazy((h) => h.stdout), stderr: lazy((h) => h.stderr), exited, kill }
}

export function makeSandboxBackend(options: {
  sandbox: string
  agent: AgentClient
  spawner: Spawner.ChildProcessSpawner["Service"]
  stats?: Stats
}): Backend {
  const call = async <A>(op: string, file: string, args: unknown[]) => {
    const started = performance.now()
    try {
      const value = (await options.agent.call(op, args)) as A
      options.stats?.record("plugin", op, performance.now() - started, { detail: file })
      return value
    } catch (error) {
      options.stats?.record("plugin", op, performance.now() - started, { detail: file, error: error instanceof AgentCallError ? error.code : String(error) })
      throw nodeError(error)
    }
  }
  return {
    host: options.sandbox,
    remote: true,
    read: async (file) => new Uint8Array(Buffer.from(await call<string>("readFile", file, [file]), "base64")),
    write: async (file, bytes) => void (await call("writeFile", file, [file, Buffer.from(bytes).toString("base64"), {}])),
    list: (directory) => call<Entry[]>("readDirectoryEntries", directory, [directory]),
    stat: async (file) => {
      const info = await call<{ type: string; size: number; mtimeMs: number; mode: number }>("stat", file, [file])
      return { type: AGENT_TYPES[info.type] ?? "other", size: info.size, mtimeMs: info.mtimeMs, mode: info.mode }
    },
    exec: (argv, execOptions) => execWith(options.spawner, argv, execOptions),
  }
}

/** The module's exports under this server: same `sandbox(directory)` as the package, routed per path. */
export function makeSandboxModule(options: { router: Router; backend: (sandbox: string) => Backend }) {
  return {
    sandbox: (directory: string): Sandbox =>
      createSandbox(directory, (file) => {
        const target = options.router.sandboxFor(file)
        return target ? options.backend(target) : localBackend
      }),
  }
}

/**
 * Make `import { sandbox } from "@remote-opencode/sandbox"` resolve to `exports`
 * in every plugin this process loads. `Bun.plugin` + `build.module` is how
 * `ensurePluginRuntime()` provides `effect` and `@opencode/plugin`. Adding the
 * name to the object `ensurePluginRuntime()` returns makes its `provides()` true,
 * so `prepareSource` doesn't track a missing `node_modules/@remote-opencode/sandbox`.
 */
export function provideSandboxModule(exports: Record<string, unknown>) {
  Bun.plugin({
    name: "remote-opencode-sandbox",
    setup(build) {
      build.module(MODULE_NAME, () => ({ exports, loader: "object" }))
    },
  })
  const installed = ensurePluginRuntime() as Record<string, unknown>
  installed[MODULE_NAME] = () => exports
}
