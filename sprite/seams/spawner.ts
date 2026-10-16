/**
 * THROWAWAY SPIKE (ticket 22): the process seam.
 *
 * makeSandboxSpawner is ticket 19's remote spawner: each process becomes
 * `ssh <sandbox> '<pid file; PATH; cd; exec env … argv>'` over the Brain's ssh
 * ControlMaster. stdin, stdout, stderr and the exit code pass straight through
 * the local ssh client. sshd makes each exec its own session, so the remote
 * command records `$$` in a pid file and `kill` signals the whole session with
 * `pkill -s`.
 *
 * makeRoutedSpawner sends a process to the Sandbox when the router says so
 * (cwd, or git's -C/--git-dir/--work-tree), otherwise to the Brain's own
 * cross-spawn spawner. It replaces CrossSpawnSpawner.node, the base of both
 * AppProcess (core git, snapshots, Project identity, worktrees) and Environment.
 */
import { Effect } from "effect"
import * as ChildProcess from "effect/process/ChildProcess"
import * as Spawner from "effect/process/ChildProcessSpawner"
import type { Router } from "./route"
import type { Seam, Stats } from "./stats"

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

/**
 * Ticket 24: every pid file carries this server boot's ID, so after a crash the next
 * boot can find the Sandbox processes the dead server left running (see sweepLine).
 */
export const BOOT_ID = crypto.randomUUID().slice(0, 8)

/**
 * Kills every Sandbox process session recorded by an earlier server boot and removes
 * its pid file. Run once per Sandbox at startup, before interrupted turns resume, so a
 * resumed turn doesn't run a command a second time beside the first.
 */
export function sweepLine(boot = BOOT_ID, dir = "/tmp/oc-spawn") {
  return [
    `mkdir -p ${dir}; cd ${dir} || exit 0; n=0`,
    `for f in *; do [ -f "$f" ] || continue; case "$f" in ${boot}-*) continue;; esac`,
    // The recorded pid leads its own session and group: pkill -s on Linux, a group kill elsewhere.
    `p=$(cat "$f" 2>/dev/null); [ -n "$p" ] && { pkill -KILL -s "$p" 2>/dev/null || kill -KILL -- -"$p" 2>/dev/null; } && n=$((n+1)); rm -f "$f"; done`,
    `echo $n`,
  ].join("; ")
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

const describe = (command: ChildProcess.StandardCommand) => {
  const name = command.command.split("/").at(-1) ?? command.command
  // git's subcommand is the useful key: "git rev-parse", "git write-tree".
  const sub = name === "git" ? command.args.find((arg, index) => !arg.startsWith("-") && command.args[index - 1] !== "-C" && command.args[index - 1] !== "--git-dir" && command.args[index - 1] !== "--work-tree" && command.args[index - 1] !== "-c") : undefined
  if (name === "sh" && command.args[0] === "-c") return "sh -c <exec-default>"
  return sub ? `git ${sub}` : name
}

export function makeSandboxSpawner(
  local: Spawner.ChildProcessSpawner["Service"],
  sandbox: string,
  options: { stats?: Stats; seam?: Seam } = {},
) {
  return Spawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") {
        options.stats?.record("leak", "piped-on-sandbox", 0)
        return yield* Effect.die(new Error("piped commands are not supported on a Sandbox"))
      }
      const id = `${BOOT_ID}-${crypto.randomUUID()}`
      const started = performance.now()
      const key = describe(command)
      const detail = `${command.command} ${command.args.join(" ")}`.slice(0, 200)
      const ssh = ChildProcess.make("ssh", ["-T", "-o", "BatchMode=yes", sandbox, remoteLine(command, id)], {
        stdin: command.options.stdin,
        detached: true,
        // The local ssh only needs the Brain's own environment.
        env: undefined,
        extendEnv: true,
      })
      const handle = yield* local.spawn(ssh)
      const remoteKill = (signal: string) =>
        Effect.promise(
          () =>
            Bun.spawn([
              "ssh",
              "-T",
              "-o",
              "BatchMode=yes",
              sandbox,
              `p=$(cat /tmp/oc-spawn/${id} 2>/dev/null) && pkill -${signal.replace(/^SIG/, "")} -s "$p"; rm -f /tmp/oc-spawn/${id}`,
            ]).exited,
        )
      let recorded = false
      const record = (code: number | string) => {
        if (recorded) return
        recorded = true
        options.stats?.record(options.seam ?? "process", key, performance.now() - started, {
          detail,
          error: code === 0 ? undefined : String(code),
        })
      }
      return Spawner.makeHandle({
        pid: handle.pid,
        exitCode: handle.exitCode.pipe(
          Effect.tap((code) => Effect.sync(() => record(Number(code)))),
          Effect.tapError(() => Effect.sync(() => record("signal"))),
        ),
        isRunning: handle.isRunning,
        kill: (killOptions) =>
          remoteKill(killOptions?.killSignal ?? command.options.killSignal ?? "SIGTERM").pipe(Effect.andThen(handle.kill(killOptions))),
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

export function makeRoutedSpawner(
  local: Spawner.ChildProcessSpawner["Service"],
  router: Router,
  remote: (sandbox: string) => Spawner.ChildProcessSpawner["Service"],
) {
  return Spawner.make((command) => {
    const sandbox = router.commandSandbox(command)
    return sandbox ? remote(sandbox).spawn(command) : local.spawn(command)
  })
}
