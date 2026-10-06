# OAuth callback broker

Type: grilling
Status: open
Blocked by: 13, 17
Map: [../map.md](../map.md)

## Question

Does the minimal slice need browser-redirect OAuth (provider logins, remote MCP OAuth), or can it ship with API keys and device flows only? If needed: a Worker-hosted public HTTPS callback that binds state to User + Brain + integration, survives DO eviction, validates PKCE/state, and completes the flow. This needs changing OpenCode's localhost-only MCP OAuth (upstream or via the service-composition approach).
