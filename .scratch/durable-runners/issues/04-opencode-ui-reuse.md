# Reuse OpenCode's web UI or build a Svelte client

Type: research
Status: resolved
Blocked by: none
Research: branch `research/opencode-ui-reuse`, findings at `.scratch/durable-runners/research/opencode-ui-reuse.md` on that branch
Map: [../map.md](../map.md)

## Question

Is OpenCode V2's web UI reusable or extensible for this product (Project organisation, Devbox status, Customization management), or should we build a Svelte PWA on top of the server API/SDK? Inspect `packages/app`, `packages/web`, `packages/session-ui`, `packages/ui`, `packages/gui-extensions`, `packages/client`, and `packages/sdk`: frameworks used, embeddability, extension points, and the HTTP/event-stream API surface a custom client needs (sessions, messages, permissions, streaming events). Estimate the size of a minimal Svelte client that covers session chat, permission prompts, and tool output.

## Answer

Build a dedicated Svelte PWA; don't reuse OpenCode's UI. `@opencode/app`, `ui` and `session-ui` are SolidJS and own their router and server model, and `gui-extensions` only extends the OpenCode app host. The OpenCode HTTP API (via `@opencode/client`) covers everything a minimal client needs: Sessions, paginated messages, prompt, SSE events, and permission once/always/reject. SSE is volatile, so on reconnect the client must re-fetch state; the experimental session log (`after`/`follow`) might give durable catch-up (unverified). The browser must talk to an authenticated Worker facade, not directly to the Brain. Estimate: 1.5–3 engineer-weeks for a polished chat/permission/tool-output slice, excluding auth and Devbox/Customization screens (estimate, not a fact). Full findings: [research/opencode-ui-reuse.md](../research/opencode-ui-reuse.md).

## Comments

- Graduated: [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md).
