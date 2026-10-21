/** Authorization is hand-written here, never inferred from the shared RPC or OpenCode contracts. */
export interface GatewayRoute {
  readonly scope: "global" | "project" | "session";
  readonly query: readonly string[];
  readonly body: readonly string[];
  readonly websocket?: boolean;
}

const projectQuery = ["location[directory]"];

const routes: readonly [string, RegExp, GatewayRoute][] = [
  ["GET", /^\/api\/info$/, { scope: "global", query: [], body: [] }],
  ["GET", /^\/api\/event$/, { scope: "global", query: [], body: [] }],
  ["GET", /^\/api\/project$/, { scope: "global", query: [], body: [] }],
  ["GET", /^\/api\/model$/, { scope: "project", query: projectQuery, body: [] }],
  ["GET", /^\/api\/agent$/, { scope: "project", query: projectQuery, body: [] }],
  [
    "GET",
    /^\/api\/session$/,
    {
      scope: "project",
      query: [...projectQuery, "limit", "order", "search", "parentID", "archived", "cursor"],
      body: [],
    },
  ],
  [
    "POST",
    /^\/api\/session$/,
    {
      scope: "project",
      query: projectQuery,
      body: ["title", "agent", "model", "metadata", "location", "permissions"],
    },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/prompt$/,
    {
      scope: "session",
      query: projectQuery,
      body: ["id", "text", "files", "agents", "skills", "metadata", "delivery", "resume"],
    },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/interrupt$/,
    { scope: "session", query: projectQuery, body: [] },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/agent$/,
    { scope: "session", query: projectQuery, body: ["agent"] },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/model$/,
    { scope: "session", query: projectQuery, body: ["model"] },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/permission\/[A-Za-z0-9_-]+\/reply$/,
    { scope: "session", query: projectQuery, body: ["decision", "message"] },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/form\/[A-Za-z0-9_-]+\/reply$/,
    { scope: "session", query: projectQuery, body: ["answer"] },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/revert\/stage$/,
    { scope: "session", query: projectQuery, body: ["messageID", "files"] },
  ],
  [
    "POST",
    /^\/api\/session\/[A-Za-z0-9_-]+\/revert\/commit$/,
    { scope: "session", query: projectQuery, body: [] },
  ],
  [
    "POST",
    /^\/api\/shell$/,
    { scope: "project", query: projectQuery, body: ["command", "cwd", "timeout", "metadata"] },
  ],
  ["GET", /^\/api\/session\/[A-Za-z0-9_-]+$/, { scope: "session", query: projectQuery, body: [] }],
  [
    "GET",
    /^\/api\/session\/[A-Za-z0-9_-]+\/message$/,
    { scope: "session", query: [...projectQuery, "limit", "order", "cursor"], body: [] },
  ],
  [
    "GET",
    /^\/api\/session\/[A-Za-z0-9_-]+\/form$/,
    { scope: "session", query: projectQuery, body: [] },
  ],
  [
    "GET",
    /^\/api\/session\/[A-Za-z0-9_-]+\/permission$/,
    { scope: "session", query: projectQuery, body: [] },
  ],
  ["POST", /^\/api\/pty$/, { scope: "project", query: projectQuery, body: ["cwd", "title"] }],
  ["GET", /^\/api\/pty$/, { scope: "project", query: projectQuery, body: [] }],
  ["GET", /^\/api\/pty\/[A-Za-z0-9_-]+$/, { scope: "project", query: projectQuery, body: [] }],
  [
    "PUT",
    /^\/api\/pty\/[A-Za-z0-9_-]+$/,
    { scope: "project", query: projectQuery, body: ["title", "size"] },
  ],
  ["DELETE", /^\/api\/pty\/[A-Za-z0-9_-]+$/, { scope: "project", query: projectQuery, body: [] }],
  [
    "POST",
    /^\/api\/pty\/[A-Za-z0-9_-]+\/connect-token$/,
    { scope: "project", query: projectQuery, body: [] },
  ],
  [
    "GET",
    /^\/api\/pty\/[A-Za-z0-9_-]+\/connect$/,
    { scope: "project", query: [...projectQuery, "ticket", "cursor"], body: [], websocket: true },
  ],
  ["GET", /^\/api\/fs\/read\/.+$/, { scope: "project", query: projectQuery, body: [] }],
  ["GET", /^\/api\/fs\/list$/, { scope: "project", query: [...projectQuery, "path"], body: [] }],
  [
    "GET",
    /^\/api\/fs\/find$/,
    { scope: "project", query: [...projectQuery, "query", "type", "limit"], body: [] },
  ],
  ["GET", /^\/api\/vcs\/status$/, { scope: "project", query: projectQuery, body: [] }],
  [
    "GET",
    /^\/api\/vcs\/diff$/,
    { scope: "project", query: [...projectQuery, "mode", "base", "context"], body: [] },
  ],
  [
    "GET",
    /^\/api\/session\/[A-Za-z0-9_-]+\/diff$/,
    { scope: "session", query: [...projectQuery, "from", "to", "context"], body: [] },
  ],
];

export const gatewayRoute = (method: string, path: string) =>
  routes.find(([verb, pattern]) => verb === method && pattern.test(path))?.[2];

export const safePathCharacters = (value: string) =>
  value.split("").every((character) => {
    const code = character.charCodeAt(0);

    return character !== "\\" && code > 31 && (code < 127 || code > 159);
  });

export const canonicalDirectory = (directory: string) =>
  directory.startsWith("/") &&
  directory !== "/" &&
  safePathCharacters(directory) &&
  directory
    .split("/")
    .slice(1)
    .every((part) => part !== "" && part !== "." && part !== "..");

export const relativeFile = (file: string) =>
  !file.startsWith("/") &&
  safePathCharacters(file) &&
  file.split("/").every((part) => part !== ".." && part !== "");
