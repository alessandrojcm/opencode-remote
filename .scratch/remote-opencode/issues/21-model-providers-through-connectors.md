# Model providers through Sprites Connectors

Type: task
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

If OpenCode runs on each Sandbox ([Shared Session store](20-shared-session-store.md)), agent-run code shares a box with OpenCode. Model keys in OpenCode's `auth.json` would then be readable by that code. On 2026-10-14 the User reopened the decision in [Credentials and rebuild](04-credentials-and-rebuild.md) ("OpenCode's own provider integration handles models") to explore the Sprites-native route: a Connector holds the key, and each Sprite calls `https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>` with no credential. The gateway identifies the Sprite by its Fly.io request signature ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)).

Can OpenCode use a Connector as a provider, with nothing secret on the Sprite? Test each of the User's providers (Anthropic, OpenAI, OpenRouter BYOK or managed, or a Custom API):

1. Set the provider's `options.baseURL` in OpenCode config to the gateway URL, with a placeholder `apiKey`. Does the gateway replace or strip the `Authorization` / `x-api-key` header the AI SDK always sends?
2. Do streaming responses (SSE) pass through unbuffered? Compare time to first token with a direct call.
3. Which paths does each Connector forward (the docs say each forwards a fixed set), and do OpenCode's calls (messages, responses, models list, token counting) fit them?
4. Access policy: the `sbx-` prefix or labels (restricted tokens can't set labels, ticket 14), plus `allowed_endpoints`.
5. Providers that sign in by OAuth subscription (for example Claude Pro/Max, ChatGPT, Copilot) can't sit behind a Connector. List which of the User's providers that excludes, and what a fallback would be (a Control-plane model proxy holding the token).

Creating a Connector needs an org token or the dashboard. The spike's `sbx-` token can't see or change Connectors (ticket 14), so the User creates them.

## Comments
- 2026-10-14: **the User's providers are OpenAI and OpenCode Go.** The User is creating the OpenAI Connector. OpenCode Go has no dedicated Connector, so try a Custom API Connector with OpenCode's base URL and the Go key in a header. Check first that Go authenticates with a plain API key rather than only an OpenCode account login.
- 2026-10-14: **Moot for now.** This ticket was a condition for one OpenCode server per Sandbox, which the User parked after [Shared Session store](20-shared-session-store.md). The interim plan in the map runs one server on one Sprite, with the Working copies on it. Model keys and agent code share that box anyway, so routing providers through Connectors only matters again if the User wants that isolation on the single Sprite.

## Answer

**Closed without running, as moot (the User, 2026-10-15).** The ticket was a condition for one OpenCode server per Sandbox, which the User parked after [Shared Session store](20-shared-session-store.md). Under [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), OpenCode runs only on the Brain, and agent-run code runs on the Sandboxes, so model keys in OpenCode's auth store don't share a box with that code. Model providers stay with OpenCode's own provider integration, as decided in [Credentials and rebuild](04-credentials-and-rebuild.md). Reopen this ticket if OpenCode ever runs on a Sandbox, or if model keys need to come off the Brain.
