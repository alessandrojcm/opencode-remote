# Reuse OpenCode's web UI or build a Svelte client

Type: research
Status: open
Blocked by: none
Research: branch `research/opencode-ui-reuse`, findings at `.scratch/durable-runners/research/opencode-ui-reuse.md` on that branch
Map: [../map.md](../map.md)

## Question

Is OpenCode V2's web UI reusable or extensible for this product (Project organisation, Devbox status, Customization management), or should we build a Svelte PWA on top of the server API/SDK? Inspect `packages/app`, `packages/web`, `packages/session-ui`, `packages/ui`, `packages/gui-extensions`, `packages/client`, and `packages/sdk`: frameworks used, embeddability, extension points, and the HTTP/event-stream API surface a custom client needs (sessions, messages, permissions, streaming events). Estimate the size of a minimal Svelte client that covers session chat, permission prompts, and tool output.
