/**
 * THROWAWAY SPIKE (ticket 05): durable-runners 19's deny-by-default allowlist, re-checked
 * against OpenCode 2.0.29's route table (`@opencode/protocol/dist/groups`).
 *
 * The table is keyed by OpenCode's operation ID. `allow` lists what the PWA may call through
 * `/api/oc/*`; anything else is a 404 from the Worker, so an OpenCode upgrade never widens the
 * surface by itself. Changes from durable-runners 19 (amended by its 20 and 22) are marked.
 */
export type Rule = { method: string; path: string; id: string }

// Every route OpenCode 2.0.29 serves, so a lookup can tell "denied" from "unknown".
export const ROUTES: Rule[] = [
  ["GET", "/api/agent", "agent.list"],
  ["GET", "/api/agent/:agentID", "agent.get"],
  ["GET", "/api/command", "command.list"],
  ["GET", "/api/config", "config.get"],
  ["GET", "/api/config/shell", "config.shells"],
  ["POST", "/api/credential", "credential.create"],
  ["GET", "/api/credential", "credential.list"],
  ["DELETE", "/api/credential/:credentialID", "credential.remove"],
  ["PATCH", "/api/credential/:credentialID", "credential.update"],
  ["POST", "/api/credential/:credentialID/activate", "credential.activate"],
  ["GET", "/api/event", "event.subscribe"],
  ["GET", "/api/form", "form.list"],
  ["GET", "/api/fs/find", "fs.find"],
  ["GET", "/api/fs/list", "fs.list"],
  ["GET", "/api/fs/read/*", "fs.read"],
  ["POST", "/api/experimental/fs/write", "fs.write"],
  ["GET", "/api/info", "server.info"],
  ["GET", "/api/integration", "integration.list"],
  ["GET", "/api/integration/:integrationID", "integration.get"],
  ["POST", "/api/integration/:integrationID/connect/command", "integration.command.connect"],
  ["GET", "/api/integration/:integrationID/connect/command/:attemptID", "integration.command.status"],
  ["DELETE", "/api/integration/:integrationID/connect/command/:attemptID", "integration.command.cancel"],
  ["POST", "/api/integration/:integrationID/connect/key", "integration.connect.key"],
  ["POST", "/api/integration/:integrationID/connect/oauth", "integration.oauth.connect"],
  ["GET", "/api/integration/:integrationID/connect/oauth/:attemptID", "integration.oauth.status"],
  ["DELETE", "/api/integration/:integrationID/connect/oauth/:attemptID", "integration.oauth.cancel"],
  ["POST", "/api/integration/:integrationID/connect/oauth/:attemptID/complete", "integration.oauth.complete"],
  ["GET", "/api/location", "location.get"],
  ["GET", "/api/mcp", "mcp.list"],
  ["GET", "/api/model", "model.list"],
  ["GET", "/api/model/default", "model.default"],
  ["GET", "/api/permission/request", "permission.request.list"],
  ["GET", "/api/plugin", "plugin.list"],
  ["GET", "/api/provider", "provider.list"],
  ["GET", "/api/provider/:providerID", "provider.get"],
  ["POST", "/api/pty", "pty.create"],
  ["GET", "/api/pty", "pty.list"],
  ["GET", "/api/pty/:ptyID", "pty.get"],
  ["DELETE", "/api/pty/:ptyID", "pty.remove"],
  ["PUT", "/api/pty/:ptyID", "pty.update"],
  ["POST", "/api/pty/:ptyID/connect-token", "pty.connectToken"],
  ["GET", "/api/pty/:ptyID/connect", "pty.connect"],
  ["POST", "/api/rpc/:rpcID/:method", "rpc.call"],
  ["POST", "/api/session", "session.create"],
  ["GET", "/api/session", "session.list"],
  ["GET", "/api/session/active", "session.active"],
  ["GET", "/api/session/:sessionID", "session.get"],
  ["DELETE", "/api/session/:sessionID", "session.remove"],
  ["PATCH", "/api/session/:sessionID", "session.update"],
  ["POST", "/api/session/:sessionID/agent", "session.switchAgent"],
  ["GET", "/api/session/:sessionID/diff", "session.diff"],
  ["GET", "/api/session/:sessionID/form", "session.form.list"],
  ["GET", "/api/session/:sessionID/form/:formID", "session.form.get"],
  ["POST", "/api/session/:sessionID/form/:formID/reply", "session.form.reply"],
  ["GET", "/api/session/:sessionID/inbox", "session.inbox.list"],
  ["DELETE", "/api/session/:sessionID/inbox/:inboxID", "session.inbox.cancel"],
  ["PATCH", "/api/session/:sessionID/inbox/:inboxID", "session.inbox.update"],
  ["POST", "/api/session/:sessionID/interrupt", "session.interrupt"],
  ["GET", "/api/session/:sessionID/message", "session.messages"],
  ["GET", "/api/session/:sessionID/message/:messageID", "session.message"],
  ["POST", "/api/session/:sessionID/model", "session.switchModel"],
  ["GET", "/api/session/:sessionID/permission", "session.permission.list"],
  ["POST", "/api/session/:sessionID/permission/:requestID/reply", "session.permission.reply"],
  ["POST", "/api/session/:sessionID/prompt", "session.prompt"],
  ["DELETE", "/api/session/:sessionID/revert", "session.revert.clear"],
  ["POST", "/api/session/:sessionID/revert/commit", "session.revert.commit"],
  ["POST", "/api/session/:sessionID/revert/stage", "session.revert.stage"],
  ["POST", "/api/session/:sessionID/shell", "session.shell"],
  ["POST", "/api/session/:sessionID/view", "session.view"],
  ["POST", "/api/shell", "shell.create"],
  ["GET", "/api/shell", "shell.list"],
  ["GET", "/api/shell/:id", "shell.get"],
  ["DELETE", "/api/shell/:id", "shell.remove"],
  ["GET", "/api/shell/:id/output", "shell.output"],
  ["GET", "/api/skill", "skill.list"],
  ["GET", "/api/vcs", "vcs.get"],
  ["GET", "/api/vcs/base", "vcs.base"],
  ["GET", "/api/vcs/branch", "vcs.branch.list"],
  ["GET", "/api/vcs/diff", "vcs.diff"],
  ["GET", "/api/vcs/status", "vcs.status"],
].map(([method, path, id]) => ({ method, path, id }))

const ALLOW = new Set([
  // durable-runners 19, unchanged
  "session.list", "session.get", "session.create", "session.update", "session.remove", "session.messages",
  "session.message", "session.prompt", "session.interrupt", "session.switchModel", "session.switchAgent", "session.view",
  "session.active",
  "session.inbox.list", "session.inbox.update", "session.inbox.cancel",
  "session.permission.list", "session.permission.reply",
  "session.form.list", "session.form.get", "session.form.reply", "form.list",
  "permission.request.list", "model.list", "model.default", "provider.list", "provider.get",
  "integration.list", "integration.get", "integration.connect.key",
  "integration.command.connect", "integration.command.status", "integration.command.cancel",
  "credential.create", "credential.update", "credential.activate", "credential.remove",
  "skill.list", "agent.list", "agent.get", "command.list", "plugin.list", "mcp.list",
  "config.get", "event.subscribe", "server.info", "location.get",
  // durable-runners 20: files, vcs reads, diff and revert
  "fs.list", "fs.find", "fs.read", "fs.write", "vcs.get", "vcs.base", "vcs.branch.list", "vcs.diff", "vcs.status",
  "session.diff", "session.revert.stage", "session.revert.commit", "session.revert.clear",
  // durable-runners 22: MCP OAuth start, status, cancel (complete stays Worker-internal)
  "integration.oauth.connect", "integration.oauth.status", "integration.oauth.cancel",
  // NEW (ticket 05): terminals and shell run in the Sandbox now (ADR 0004), not on the Brain
  // beside opencode.db and the model keys, so the reason 19 denied them is gone.
  "pty.create", "pty.list", "pty.get", "pty.remove", "pty.update", "pty.connectToken", "pty.connect",
  "shell.create", "shell.list", "shell.get", "shell.remove", "shell.output", "session.shell",
  // NEW (ticket 05): plugin RPC, narrowed by RPC_ALLOW below
  "rpc.call",
])

// Plugin RPC the PWA may call (ticket 11's lifecycle methods, ticket 24's probe), and only at /srv/brain.
const RPC_ALLOW = new Set(["brain.probe/whoami", "brain.probe/project", "brain.lifecycle/create", "brain.lifecycle/reset", "brain.lifecycle/remove"])

const BRAIN_DIR = "/srv/brain"
// A Project Location, the Brain's RPC Location, or (spike only) the scratch Project brain/run.sh creates.
const DIRECTORY = /^(\/projects\/[^/]+\/[^/]+|\/srv\/brain|\/home\/sprite\/spike-05\/project)$/

const compiled = ROUTES.map((rule) => ({
  ...rule,
  pattern: new RegExp(
    "^" + rule.path.replace(/\*$/, "(?<rest>.+)").replace(/:([A-Za-z]+)/g, "(?<$1>[^/]+)") + "$",
  ),
}))

export type Verdict =
  | { ok: true; id: string }
  | { ok: false; status: 403 | 404; reason: string }

/** Decide one `/api/oc/*` request. `path` is the OpenCode path, with `/api/oc` already stripped. */
export function check(method: string, path: string, directory: string | null): Verdict {
  // A WebSocket upgrade is a GET; treat HEAD as GET.
  const verb = method === "HEAD" ? "GET" : method
  let match: { id: string; groups: Record<string, string> } | undefined
  for (const rule of compiled) {
    if (rule.method !== verb) continue
    const m = rule.pattern.exec(path)
    // Literal paths win over parameters (/api/session/active before /api/session/:sessionID): the table lists them first.
    if (m) {
      match = { id: rule.id, groups: m.groups ?? {} }
      break
    }
  }
  if (!match) return { ok: false, status: 404, reason: `no OpenCode route ${verb} ${path}` }
  if (!ALLOW.has(match.id)) return { ok: false, status: 404, reason: `${match.id} is not allowlisted` }
  if (directory !== null && !DIRECTORY.test(directory)) return { ok: false, status: 403, reason: `directory ${directory}` }
  if (match.id === "rpc.call") {
    const key = `${match.groups.rpcID}/${match.groups.method}`
    if (!RPC_ALLOW.has(key)) return { ok: false, status: 404, reason: `rpc ${key} is not allowlisted` }
    if (directory !== BRAIN_DIR) return { ok: false, status: 403, reason: `rpc only at ${BRAIN_DIR}` }
  }
  return { ok: true, id: match.id }
}
