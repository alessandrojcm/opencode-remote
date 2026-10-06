# Provider and MCP auth in the workerd profile

Type: research
Status: open
Blocked by: none
Research: branch `research/provider-and-mcp-auth-in-workerd`, findings at `.scratch/durable-runners/research/provider-and-mcp-auth-in-workerd.md` on that branch
Map: [../map.md](../map.md)

## Question

How does OpenCode V2 store and use model provider credentials (API keys and OAuth flows such as Anthropic/GitHub Copilot/OpenAI login) and MCP credentials (remote MCP OAuth), and which of those work inside the workerd profile? Find where credentials live (files, DB tables, env), the server API for setting them, whether OAuth callback flows assume localhost, and how stdio MCP servers could instead run on the Devbox or be replaced by remote MCP.
