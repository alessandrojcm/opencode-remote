# OAuth callback broker

Type: grilling
Status: open
Blocked by: 13, 17
Map: [../map.md](../map.md)

## Question

Does the minimal slice need browser-redirect OAuth (provider logins, remote MCP OAuth), or can it ship with API keys and device flows only? If needed: a Worker-hosted public HTTPS callback that binds state to User + Brain + integration, survives DO eviction, validates PKCE/state, and completes the flow. This needs changing OpenCode's localhost-only MCP OAuth (upstream or via the service-composition approach).

## Comments

- From [Credential storage and injection](13-credential-storage-and-injection.md): completed OAuth credentials live in the Brain's OpenCode credential store (no app-layer encryption in the slice). Pending attempts must live in DO storage to survive eviction, as Link Namespace keeps its `login_id`. A GitHub App now handles sign-in, so the broker may share the edge Worker's callback route.
- From [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md): `integration.oauth.*` is off the gateway allowlist until this ticket decides the broker. If it's built, the callback goes under `/auth/*` or `/oauth/*` in the gateway, and the OAuth routes are added to the allowlist deliberately.
