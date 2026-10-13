// Runs every OpenCode Shell command for a mounted Project inside its Sandbox
// Sprite (ticket 09). Global OpenCode V2 plugin with no dependencies: copy it to
// ~/.config/opencode/plugins/sandbox-shell.ts on the Brain, and
// sprite/brain/sandbox-shell to ~/.local/bin/sandbox-shell.
//
// Routing, decided per command from its working directory:
// - inside an SSHFS mount of a Sandbox (fuse.sshfs, source "<sandbox>:<path>"):
//   run on that Sandbox, at the same path;
// - inside a Config repo (~/.agents, ~/.config/opencode): run on the Brain,
//   untouched (ticket 13);
// - anywhere else: refuse, exit 126.
//
// The hook swaps the shell executable rather than the command, so OpenCode
// records and shows the original command. Variables that differ from the
// server's own environment (TERM, OPENCODE_TERMINAL, anything other plugins or
// the Session set) are forwarded; the Brain's PATH and HOME are not.

const HOME = Bun.env.HOME ?? "/home/sprite"
const WRAPPER = `${HOME}/.local/bin/sandbox-shell`
const BRAIN_ROOTS = [`${HOME}/.agents`, `${HOME}/.config/opencode`]
// Spike only: extra Brain roots, one per line (e.g. a local control checkout).
const EXTRA_ROOTS = `${HOME}/.config/sprite-spike/brain-roots`

async function brainRoots() {
  const file = Bun.file(EXTRA_ROOTS)
  if (!(await file.exists())) return BRAIN_ROOTS
  const extra = (await file.text()).split("\n").map((line) => line.trim()).filter((line) => line.startsWith("/"))
  return [...BRAIN_ROOTS, ...extra]
}
const SKIP = new Set(["PATH", "HOME", "PWD", "OLDPWD", "SHLVL", "_", "USER", "LOGNAME", "SHELL"])

interface Mount {
  sandbox: string
  remote: string
  local: string
}

function log(message: string, extra?: unknown) {
  console.log(`[sandbox-shell] ${new Date().toISOString()} ${message}${extra === undefined ? "" : ` ${JSON.stringify(extra)}`}`)
}

function within(dir: string, root: string) {
  return dir === root || dir.startsWith(root.endsWith("/") ? root : `${root}/`)
}

function unescape(field: string) {
  return field.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)))
}

async function mounts(): Promise<Mount[]> {
  const text = await Bun.file("/proc/self/mounts").text()
  const found: Mount[] = []
  for (const line of text.split("\n")) {
    const [source, target, type] = line.split(" ")
    if (type !== "fuse.sshfs" || !source || !target) continue
    const colon = source.indexOf(":")
    if (colon <= 0) continue
    found.push({ sandbox: unescape(source.slice(0, colon)), remote: unescape(source.slice(colon + 1)), local: unescape(target) })
  }
  // Longest mount point first, in case mounts nest.
  return found.sort((a, b) => b.local.length - a.local.length)
}

export default {
  id: "sandbox-shell",
  async setup(ctx: any) {
    log("loaded", { directory: ctx.location?.directory })
    await ctx.shell.hook("create.before", async (event: any) => {
      try {
        if (event.shell === WRAPPER) return // another instance already routed it
        const cwd: string = event.cwd
        if ((await brainRoots()).some((root) => within(cwd, root))) {
          log("brain", { cwd })
          return
        }
        const mount = (await mounts()).find((m) => within(cwd, m.local))
        event.shell = WRAPPER
        if (!mount) {
          event.env.SANDBOX_REFUSE = `sandbox-shell: refused, ${cwd} is not in a mounted Project or a Config repo`
          log("refuse", { cwd })
          return
        }
        const forward = Object.keys(event.env).filter(
          (key) =>
            /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
            !SKIP.has(key) &&
            !key.startsWith("SANDBOX_") &&
            event.env[key] !== undefined &&
            event.env[key] !== Bun.env[key],
        )
        event.env.SANDBOX_NAME = mount.sandbox
        event.env.SANDBOX_CWD = mount.remote + cwd.slice(mount.local.length)
        event.env.SANDBOX_ENV = forward.join(" ")
        log("sandbox", { sandbox: mount.sandbox, cwd: event.env.SANDBOX_CWD, forward })
      } catch (error) {
        // Never let a hook failure break every shell call; refuse instead of
        // silently running on the Brain.
        event.shell = WRAPPER
        event.env.SANDBOX_REFUSE = `sandbox-shell: routing failed: ${String(error)}`
        log("error", { error: String(error) })
      }
    })
  },
}
