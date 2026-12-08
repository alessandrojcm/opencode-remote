import { safePathCharacters } from "@remote-opencode/contracts";

/**
 * Authorization is hand-written here, never inferred from the shared RPC or OpenCode contracts.
 * Each admitted OpenCode route names its operation; anything unlisted is denied.
 */
export type GatewayOperation =
  | "info"
  | "events"
  | "projects"
  | "models"
  | "agents"
  | "commands"
  | "skills"
  | "session.list"
  | "session.active"
  | "session.create"
  | "session.get"
  | "session.prompt"
  | "session.command"
  | "session.compact"
  | "session.shell"
  | "session.interrupt"
  | "session.agent"
  | "session.model"
  | "session.permission.reply"
  | "session.form.reply"
  | "session.revert.stage"
  | "session.revert.clear"
  | "session.revert.commit"
  | "session.messages"
  | "session.forms"
  | "session.permissions"
  | "session.diff"
  | "shell.list"
  | "shell.create"
  | "shell.get"
  | "shell.output"
  | "shell.remove"
  | "pty.list"
  | "pty.create"
  | "pty.get"
  | "pty.update"
  | "pty.remove"
  | "pty.connect-token"
  | "pty.connect"
  | "fs.read"
  | "fs.list"
  | "fs.find"
  | "vcs.status"
  | "vcs.diff";

export interface GatewayRoute {
  readonly operation: GatewayOperation;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  /** `:name` matches one ID segment; a final `*name` matches the (still encoded) rest. */
  readonly path: string;
  /** `session` routes carry `:sessionID`; the Brain checks that Session's exact Location. */
  readonly scope: "global" | "project" | "session";
  readonly query: readonly string[];
  readonly body: readonly string[];
  readonly websocket?: boolean;
}

/** Named path parameters of a matched route. */
export interface GatewayParams {
  readonly sessionID?: string;
  readonly ptyID?: string;
  readonly shellID?: string;
  readonly file?: string;
}

export interface GatewayMatch {
  readonly route: GatewayRoute;
  readonly params: GatewayParams;
}

const project = ["location[directory]"];

const route = (
  operation: GatewayOperation,
  method: GatewayRoute["method"],
  path: string,
  scope: GatewayRoute["scope"],
  options: { readonly query?: readonly string[]; readonly body?: readonly string[] } = {},
): GatewayRoute => ({
  operation,
  method,
  path,
  scope,
  query: scope === "global" ? [] : [...project, ...(options.query ?? [])],
  body: options.body ?? [],
});

const routes: readonly GatewayRoute[] = [
  route("info", "GET", "/api/info", "global"),
  route("events", "GET", "/api/event", "global"),
  route("projects", "GET", "/api/project", "global"),
  route("models", "GET", "/api/model", "project"),
  route("agents", "GET", "/api/agent", "project"),
  route("commands", "GET", "/api/command", "project"),
  route("skills", "GET", "/api/skill", "project"),
  route("session.list", "GET", "/api/session", "project", {
    query: ["limit", "order", "search", "parentID", "archived", "cursor"],
  }),
  // Only running IDs, needed to reconcile after missing live events; no execution capability.
  route("session.active", "GET", "/api/session/active", "global"),
  route("session.create", "POST", "/api/session", "project", {
    body: ["title", "agent", "model", "metadata", "location", "permissions"],
  }),
  route("session.prompt", "POST", "/api/session/:sessionID/prompt", "session", {
    body: ["id", "text", "files", "agents", "skills", "metadata", "delivery", "resume"],
  }),
  route("session.command", "POST", "/api/session/:sessionID/command", "session", {
    body: ["name", "text", "files", "agents", "skills", "delivery"],
  }),
  route("session.compact", "POST", "/api/session/:sessionID/compact", "session", {
    body: ["id", "delivery"],
  }),
  route("session.shell", "POST", "/api/session/:sessionID/shell", "session", {
    body: ["id", "command"],
  }),
  route("session.interrupt", "POST", "/api/session/:sessionID/interrupt", "session"),
  route("session.agent", "POST", "/api/session/:sessionID/agent", "session", { body: ["agent"] }),
  route("session.model", "POST", "/api/session/:sessionID/model", "session", { body: ["model"] }),
  route(
    "session.permission.reply",
    "POST",
    "/api/session/:sessionID/permission/:requestID/reply",
    "session",
    { body: ["decision", "message"] },
  ),
  route("session.form.reply", "POST", "/api/session/:sessionID/form/:formID/reply", "session", {
    body: ["answer"],
  }),
  route("session.revert.stage", "POST", "/api/session/:sessionID/revert/stage", "session", {
    body: ["messageID", "files"],
  }),
  route("session.revert.clear", "DELETE", "/api/session/:sessionID/revert", "session"),
  route("session.revert.commit", "POST", "/api/session/:sessionID/revert/commit", "session"),
  route("session.get", "GET", "/api/session/:sessionID", "session"),
  route("session.messages", "GET", "/api/session/:sessionID/message", "session", {
    query: ["limit", "order", "cursor"],
  }),
  route("session.forms", "GET", "/api/session/:sessionID/form", "session"),
  route("session.permissions", "GET", "/api/session/:sessionID/permission", "session"),
  route("session.diff", "GET", "/api/session/:sessionID/diff", "session", {
    query: ["from", "to", "context"],
  }),
  route("shell.list", "GET", "/api/shell", "project"),
  route("shell.create", "POST", "/api/shell", "project", {
    body: ["command", "cwd", "timeout", "metadata"],
  }),
  route("shell.get", "GET", "/api/shell/:shellID", "project"),
  route("shell.output", "GET", "/api/shell/:shellID/output", "project", {
    query: ["cursor", "limit"],
  }),
  route("shell.remove", "DELETE", "/api/shell/:shellID", "project"),
  route("pty.create", "POST", "/api/pty", "project", { body: ["cwd", "title"] }),
  route("pty.list", "GET", "/api/pty", "project"),
  route("pty.get", "GET", "/api/pty/:ptyID", "project"),
  route("pty.update", "PUT", "/api/pty/:ptyID", "project", { body: ["title", "size"] }),
  route("pty.remove", "DELETE", "/api/pty/:ptyID", "project"),
  route("pty.connect-token", "POST", "/api/pty/:ptyID/connect-token", "project"),
  {
    ...route("pty.connect", "GET", "/api/pty/:ptyID/connect", "project", {
      query: ["ticket", "cursor"],
    }),
    websocket: true,
  },
  route("fs.read", "GET", "/api/fs/read/*file", "project"),
  route("fs.list", "GET", "/api/fs/list", "project", { query: ["path"] }),
  route("fs.find", "GET", "/api/fs/find", "project", { query: ["query", "type", "limit"] }),
  route("vcs.status", "GET", "/api/vcs/status", "project"),
  route("vcs.diff", "GET", "/api/vcs/diff", "project", { query: ["mode", "base", "context"] }),
];

const ID = /^[A-Za-z0-9_-]+$/;

const matchPath = (template: string, path: string): Record<string, string> | undefined => {
  const expected = template.split("/");
  const actual = path.split("/");
  const params: Record<string, string> = {};

  for (const [index, part] of expected.entries()) {
    if (part.startsWith("*")) {
      const rest = actual.slice(index).join("/");

      if (!rest) return undefined;
      params[part.slice(1)] = rest;

      return params;
    }

    const value = actual[index];

    if (value === undefined) return undefined;

    if (part.startsWith(":")) {
      if (!ID.test(value)) return undefined;
      params[part.slice(1)] = value;
    } else if (part !== value) return undefined;
  }

  return actual.length === expected.length ? params : undefined;
};

export const gatewayRoute = (method: string, path: string): GatewayMatch | undefined => {
  for (const candidate of routes) {
    if (candidate.method !== method) continue;
    const params = matchPath(candidate.path, path);

    if (params) return { route: candidate, params };
  }
};

/** A Working-copy-relative path: never absolute, empty-segmented or climbing out with `..`. */
export const relativeFile = (file: string) =>
  !file.startsWith("/") &&
  safePathCharacters(file) &&
  file.split("/").every((part) => part !== ".." && part !== "");
