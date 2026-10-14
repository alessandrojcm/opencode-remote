/**
 * THROWAWAY SPIKE (ticket 23): the guardrail. A plugin runs in the Brain's
 * process, so direct file and process APIs reach the Brain's disk, not the
 * Project's Sandbox. Before activation, scan each plugin's local module graph
 * (relative imports, never node_modules, the same walk `prepareSource` does) for
 * those APIs and warn, naming the plugin and pointing at
 * `@remote-opencode/sandbox`. It warns; it doesn't block, because Brain-side use
 * (a Config repo, the plugin's own `.opencode/` files on the mirror) is legal.
 */
import { readFileSync, statSync } from "node:fs"
import path from "node:path"

export interface Finding {
  readonly file: string
  readonly what: string
}

const DIRECT_MODULES = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises", "child_process", "node:child_process"])
const BUN_GLOBALS = /\bBun\s*\.\s*(\$|spawnSync|spawn|file|write)(?![\w$])/g
const BUN_NAMED = /import\s*\{([^}]*)\}\s*from\s*["']bun["']/g
const BUN_NAMES = new Set(["$", "spawn", "spawnSync", "file", "write"])

const loaderFor = (file: string) => (file.endsWith("tsx") ? "tsx" : file.endsWith("jsx") ? "jsx" : /\.[cm]?ts$/.test(file) ? "ts" : "js")

/**
 * The plugin's server entrypoint: itself for a file; for a directory, `server`
 * then the directory itself, the order `Host.resolve` tries. (Not `Host.resolve`
 * itself: under Bun it throws for a directory without a `tui` entry, because
 * Bun's resolve error carries no `code`.)
 */
export function pluginEntrypoint(target: string): string | undefined {
  try {
    if (!statSync(target).isDirectory()) return target
  } catch {
    return undefined
  }
  for (const specifier of [path.join(target, "server"), target]) {
    try {
      return Bun.resolveSync(specifier, target)
    } catch {}
  }
  return undefined
}

export function scanPlugin(entrypoint: string): Finding[] {
  const findings: Finding[] = []
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file) || file.split(path.sep).includes("node_modules")) return
    seen.add(file)
    if (!/\.[cm]?[jt]sx?$/.test(file)) return
    let source: string
    let code: string
    let imports: ReturnType<Bun.Transpiler["scan"]>["imports"]
    try {
      source = readFileSync(file, "utf8")
      const transpiler = new Bun.Transpiler({ loader: loaderFor(file), target: "bun" })
      imports = transpiler.scan(source).imports
      // Comments and types are gone after a transform, so the regexes see code only.
      code = transpiler.transformSync(source)
    } catch {
      return
    }
    for (const item of imports) {
      if (DIRECT_MODULES.has(item.path)) findings.push({ file, what: `import "${item.path}"` })
      if (item.path.startsWith("./") || item.path.startsWith("../")) {
        try {
          visit(Bun.resolveSync(item.path, path.dirname(file)))
        } catch {}
      }
    }
    for (const match of code.matchAll(BUN_GLOBALS)) findings.push({ file, what: `Bun.${match[1]}` })
    for (const match of code.matchAll(BUN_NAMED))
      for (const name of match[1]!.split(",").map((part) => part.trim().split(/\s+as\s+/)[0]!))
        if (BUN_NAMES.has(name)) findings.push({ file, what: `import { ${name} } from "bun"` })
  }
  visit(entrypoint)
  // One line per file and API.
  return [...new Map(findings.map((finding) => [`${finding.file}\0${finding.what}`, finding])).values()]
}

export function warningText(target: string, findings: readonly Finding[]) {
  const where = [...new Set(findings.map((finding) => `${finding.what} in ${finding.file}`))].join("; ")
  return `plugin ${target} uses direct file or process APIs, which run on the Brain, not on the Project's Sandbox (${where}). Use sandbox(ctx.location.directory) from "@remote-opencode/sandbox" for Project files and processes.`
}

/**
 * Scans a plugin target on every activation (any file in its graph may have
 * changed; a scan is a few ms) and logs only when its findings change.
 */
export function makePluginGuard(log: (message: string) => void = (message) => console.warn(`[spike] ${message}`)) {
  const warnings = new Map<string, { key: string; findings: Finding[] }>()
  return {
    check: (target: string) => {
      const entrypoint = pluginEntrypoint(target)
      if (!entrypoint) return
      const findings = scanPlugin(entrypoint)
      const key = JSON.stringify(findings)
      if (warnings.get(target)?.key === key) return
      warnings.set(target, { key, findings })
      if (findings.length) log(warningText(target, findings))
    },
    /** `GET /spike/plugin-warnings`: every plugin target scanned, with what it was flagged for. */
    snapshot: () => Object.fromEntries([...warnings].filter(([, value]) => value.findings.length).map(([target, value]) => [target, value.findings])),
  }
}

export type PluginGuard = ReturnType<typeof makePluginGuard>
