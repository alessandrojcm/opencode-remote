# Provider and MCP auth in the workerd profile

Type: research
Status: resolved
Blocked by: none
Research: branch `research/provider-and-mcp-auth-in-workerd`, findings at `.scratch/durable-runners/research/provider-and-mcp-auth-in-workerd.md` on that branch
Map: [../map.md](../map.md)

## Question

How does OpenCode V2 store and use model provider credentials (API keys and OAuth flows such as Anthropic/GitHub Copilot/OpenAI login) and MCP credentials (remote MCP OAuth), and which of those work inside the workerd profile? Find where credentials live (files, DB tables, env), the server API for setting them, whether OAuth callback flows assume localhost, and how stdio MCP servers could instead run on the Devbox or be replaced by remote MCP.

## Answer

Credentials live in OpenCode's `credential` SQLite table, which is the Brain DO's storage under workerd. It holds raw JSON (API key or OAuth tokens), one per integration, and isn't partitioned by User. API keys can be set through `POST /api/integration/:id/connect/key`. The credential-list endpoint returns secrets, so never expose it to the browser. Browser-loopback OAuth (e.g. ChatGPT browser login) needs `node:http` on localhost and fails on workerd. Device flows (GitHub Copilot, ChatGPT headless) work over `fetch`, but the in-flight attempt is memory-only, so a DO eviction during the flow loses it. There's no built-in Anthropic OAuth, so Anthropic uses an API key. Remote MCP connects fine, but its OAuth authorization always starts a localhost server, so it fails on workerd. Stdio MCP could run on the Devbox through `Environment.spawner` (bidirectional stdio proxy), or be replaced by remote MCP. A Brain must be unambiguously User-scoped, and secrets should be envelope-encrypted at the application layer. Full findings: [research/provider-and-mcp-auth-in-workerd.md](../research/provider-and-mcp-auth-in-workerd.md).

## Comments

- Graduated: [OAuth callback broker](22-oauth-callback-broker.md).
- Input for [Durable Object topology and ownership](09-durable-object-topology.md): a shared Brain would make the global credential table a cross-User boundary; favour one Brain per User.
