/**
 * THROWAWAY SPIKE (ticket 24): drives items 1–4 against a running `brain/run.sh` server.
 * Usage: bun brain/probe-24.ts ROOT [port]   (ROOT as given to run.sh)
 * Prints one line per check and writes ROOT/probe-24.json.
 */
import path from "node:path"

const ROOT = process.argv[2]
if (!ROOT) throw new Error("usage: bun brain/probe-24.ts ROOT [port]")
const BASE = `http://127.0.0.1:${process.argv[3] ?? Bun.env.SPIKE_PORT ?? 8094}`
const password = (await Bun.file(`${ROOT}/xdg/password`).text()).trim()
const auth = `Basic ${btoa(`opencode:${password}`)}`
const BRAIN = Bun.env.SPIKE_BRAIN_DIR ?? `${ROOT}/brain`
const GLOBAL = `${ROOT}/xdg/config/opencode`
// A routed Project lives on the Sandbox: set SPIKE_PROBE_PROJECT and SPIKE_PROBE_SSH (the Sandbox's ssh alias).
const PROJECT = Bun.env.SPIKE_PROBE_PROJECT ?? `${ROOT}/project`
const SSH_HOST = Bun.env.SPIKE_PROBE_SSH
const PLUGINS = path.join(import.meta.dir, "plugins")
const report: Record<string, unknown> = {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function api(method: string, route: string, directory?: string, body?: unknown) {
  const response = await fetch(`${BASE}${route}`, {
    method,
    headers: {
      authorization: auth,
      ...(directory ? { "x-opencode-directory": directory } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) }
  } catch {
    return { status: response.status, body: text }
  }
}

type PluginRow = { id: string; state: { status: string; error?: string } }
const WATCHED = ["brain.task", "brain.probe", "brain.reset-tool", "user-probe", "opencode.agent"]
async function plugins(directory: string) {
  const { body } = await api("GET", "/api/plugin", directory)
  const rows = (body.data ?? []) as PluginRow[]
  return Object.fromEntries(
    WATCHED.map((id) => {
      const row = rows.find((r) => r.id === id)
      return [id, row ? row.state.status + (row.state.error ? `: ${row.state.error}` : "") : "absent"]
    }),
  )
}
const whoami = async (directory: string) => {
  const { status, body } = await api("POST", "/api/rpc/brain.probe/whoami", directory, { input: {} })
  return status === 200 ? `${body.output.version}/${body.output.instance}` : `HTTP ${status} ${JSON.stringify(body).slice(0, 160)}`
}
const line = (label: string, value: unknown) => console.log(`${label.padEnd(44)} ${JSON.stringify(value)}`)

/** Waits for /api/plugin at `directory` to differ from `before`, then lets it settle. */
async function settle(directory: string, before: string, ms = 6000) {
  const started = Date.now()
  while (Date.now() - started < ms) {
    await sleep(250)
    if (JSON.stringify(await plugins(directory)) !== before) break
  }
  await sleep(750)
  return Date.now() - started
}

// ---------- 1. Reach ----------
// The user-probe plugin is a global Config-repo plugin, so `-*` has something else to remove.
await Bun.write(
  `${GLOBAL}/plugins/user-probe.ts`,
  `export default { id: "user-probe", setup() { console.log("[user-probe] setup") } }\n`,
)
await sleep(2000)
const reach: Record<string, unknown> = {}
reach.projectFirstBoot = await plugins(PROJECT) // the Project's first request: it boots here
for (const [name, dir] of Object.entries({ brain: BRAIN, global: GLOBAL, project: PROJECT })) reach[name] = await plugins(dir)
report.reach = reach
for (const [k, v] of Object.entries(reach)) line(`1 reach ${k}`, v)

// ---------- 2. RPC ----------
const rpc = {
  whoamiBrain: await whoami(BRAIN),
  projectViaBrain: (await api("POST", "/api/rpc/brain.probe/project", BRAIN, { input: { project: PROJECT } })).body,
  whoamiProject: await whoami(PROJECT),
}
report.rpc = rpc
for (const [k, v] of Object.entries(rpc)) line(`2 rpc ${k}`, v)

// ---------- 3. Guard ----------
const globalBase = `{ "update": "disable" }\n`
const writeConfig = async (scope: "project" | "global", selector?: string) => {
  if (scope === "project") {
    const file = `${PROJECT}/.opencode/opencode.json`
    const body = selector ? JSON.stringify({ plugins: [selector] }) + "\n" : undefined
    if (SSH_HOST) {
      const remote = body ? `mkdir -p ${PROJECT}/.opencode && cat > ${file}` : `rm -f ${file}`
      await Bun.$`ssh -T ${SSH_HOST} ${remote} < ${new Response(body ?? "")}`.quiet()
    } else if (body) await Bun.write(file, body)
    else await Bun.$`rm -f ${file}`.quiet()
  } else {
    await Bun.write(`${GLOBAL}/opencode.jsonc`, selector ? JSON.stringify({ update: "disable", plugins: [selector] }) + "\n" : globalBase)
  }
}
const guard: Record<string, unknown> = {}
for (const on of [false, true]) {
  await api("POST", "/spike/brain/guard", undefined, { on })
  for (const scope of ["project", "global"] as const) {
    for (const selector of ["-*", "-brain.probe", "-brain.*"]) {
      const before = JSON.stringify(await plugins(PROJECT))
      await writeConfig(scope, selector)
      const waited = await settle(PROJECT, before)
      const result = { waitedMs: waited, project: await plugins(PROJECT), brain: await plugins(BRAIN) }
      const key = `guard=${on ? "on" : "off"} ${scope} ${selector}`
      guard[key] = result
      line(`3 ${key} project`, result.project)
      line(`3 ${key} brain`, result.brain)
      const dirty = JSON.stringify(await plugins(PROJECT))
      await writeConfig(scope)
      await settle(PROJECT, dirty)
    }
  }
}
await api("POST", "/spike/brain/guard", undefined, { on: true })
report.guard = guard

// ---------- 4. Hot reload ----------
const source = await Bun.file(`${PLUGINS}/probe.ts`).text()
const variant = async (name: string, edit: (s: string) => string) => {
  const file = `${PLUGINS}/_release-${name}.ts`
  await Bun.write(file, edit(source))
  return file
}
const everywhere = async () => ({ brain: await whoami(BRAIN), global: await whoami(GLOBAL), project: await whoami(PROJECT) })
const hot: Record<string, unknown> = { before: await everywhere() }
line("4 before", hot.before)
const cases: [string, (s: string) => string][] = [
  ["v2", (s) => s.replace(`PROBE_VERSION = "v1"`, `PROBE_VERSION = "v2"`)],
  ["syntax-error", (s) => s.replace(`PROBE_VERSION = "v1"`, `PROBE_VERSION = "v3" +;`)],
  ["other-server", (s) => s.replace(`serverVersion = SERVER_VERSION`, `serverVersion = "seams-9.9.9"`)],
  ["setup-throws", (s) => s.replace(`PROBE_VERSION = "v1"`, `PROBE_VERSION = "v4"`).replace("BREAK_SETUP = false", "BREAK_SETUP = true")],
  ["v5-after-broken", (s) => s.replace(`PROBE_VERSION = "v1"`, `PROBE_VERSION = "v5"`)],
]
for (const [name, edit] of cases) {
  const file = await variant(name, edit)
  const load = (await api("POST", "/spike/brain/load", undefined, { file })).body
  await sleep(1500)
  const result = { load, whoami: await everywhere(), state: (await plugins(PROJECT))["brain.probe"], brainState: (await plugins(BRAIN))["brain.probe"] }
  hot[name] = result
  line(`4 ${name}`, result)
}
await Bun.$`rm -f ${PLUGINS}/_release-*.ts ${GLOBAL}/plugins/user-probe.ts`.quiet()
report.hotReload = hot

await Bun.write(`${ROOT}/probe-24.json`, JSON.stringify(report, null, 2))
console.log(`wrote ${ROOT}/probe-24.json`)
