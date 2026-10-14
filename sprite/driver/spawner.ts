/**
 * THROWAWAY SPIKE (ticket 19): a ChildProcessSpawner whose processes run on a
 * Sandbox Sprite over the Brain's ssh (ControlMaster) connection.
 *
 * Every process becomes `ssh <sandbox> '<cd; env; exec argv>'`. stdin, stdout,
 * stderr and the exit code pass straight through the local ssh client. sshd
 * makes each exec its own session, so the remote command records `$$` in a pid
 * file and `kill` signals the whole session with `pkill -s`.
 */
import { Effect } from "effect"
import * as ChildProcess from "effect/process/ChildProcess"
import * as Spawner from "effect/process/ChildProcessSpawner"

export const shq = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const SKIP = new Set(["PATH", "HOME", "PWD", "OLDPWD", "SHLVL", "_", "USER", "LOGNAME", "SHELL", "TMPDIR"])

/** Only variables the caller added or changed; the Sandbox keeps its own PATH and HOME. */
function forwarded(env: Record<string, string | undefined> | undefined) {
  return Object.entries(env ?? {}).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined &&
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(entry[0]) &&
      !SKIP.has(entry[0]) &&
      process.env[entry[0]] !== entry[1],
  )
}

export function remoteLine(command: ChildProcess.StandardCommand, id: string) {
  const { cwd, env, shell } = command.options
  const exports = forwarded(env).map(([key, value]) => `${key}=${shq(value)}`)
  const argv = shell
    ? `bash -c ${shq([command.command, ...command.args].join(" "))}`
    : [command.command, ...command.args].map(shq).join(" ")
  return [
    `mkdir -p /tmp/oc-spawn && echo $$ > /tmp/oc-spawn/${id}`,
    `export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"`,
    cwd ? `cd -- ${shq(cwd)} || exit 127` : undefined,
    `exec ${exports.length ? `env ${exports.join(" ")} ` : ""}${argv}`,
  ]
    .filter(Boolean)
    .join("; ")
}

export interface Trace {
  at: number
  command: string
  ms?: number
  code?: number
}
export const traces: Trace[] = []

export function makeSandboxSpawner(local: Spawner.ChildProcessSpawner["Service"], sandbox: string) {
  return Spawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") return yield* Effect.die(new Error("piped commands are not supported"))
      const id = crypto.randomUUID()
      const trace: Trace = { at: Date.now(), command: `${command.command} ${command.args.join(" ")}`.slice(0, 200) }
      traces.push(trace)
      if (traces.length > 500) traces.shift()
      const ssh = ChildProcess.make("ssh", ["-T", "-o", "BatchMode=yes", sandbox, remoteLine(command, id)], {
        stdin: command.options.stdin,
        detached: true,
        // The local ssh only needs the Brain's own environment.
        env: undefined,
        extendEnv: true,
      })
      const handle = yield* local.spawn(ssh)
      const remoteKill = (signal: string) =>
        Effect.promise(() =>
          Bun.spawn(["ssh", "-T", "-o", "BatchMode=yes", sandbox, `p=$(cat /tmp/oc-spawn/${id} 2>/dev/null) && pkill -${signal.replace(/^SIG/, "")} -s "$p"; rm -f /tmp/oc-spawn/${id}`]).exited,
        )
      return Spawner.makeHandle({
        pid: handle.pid,
        exitCode: handle.exitCode.pipe(
          Effect.tap((code) =>
            Effect.sync(() => {
              trace.ms = Date.now() - trace.at
              trace.code = Number(code)
            }),
          ),
        ),
        isRunning: handle.isRunning,
        kill: (options) =>
          remoteKill(options?.killSignal ?? command.options.killSignal ?? "SIGTERM").pipe(
            Effect.andThen(handle.kill(options)),
          ),
        stdin: handle.stdin,
        stdout: handle.stdout,
        stderr: handle.stderr,
        all: handle.all,
        getInputFd: handle.getInputFd,
        getOutputFd: handle.getOutputFd,
        unref: handle.unref,
      })
    }),
  )
}
