# Cloudflare agent primitives catalogue

Type: research
Status: open
Blocked by: none
Research: branch `research/cloudflare-agent-primitives`, findings at `.scratch/durable-runners/research/cloudflare-agent-primitives.md` on that branch
Map: [../map.md](../map.md)

## Question

Which Cloudflare primitives are relevant, and what does each offer, cost, and limit? Cover: Agents SDK (Agent class, state, scheduling, WebSockets/hibernation), Durable Objects (SQLite limits, alarms, CPU/duration limits for long agent turns, outbound fetch/WebSocket limits), Workflows, Artifacts, Secrets Store, Workers KV/R2/D1, Cloudflare Access and Zero Trust for auth, Worker Loader / Dynamic Workers, Sandbox SDK / Containers (as a comparison point to Namespace), AI Gateway, and PWA hosting via Workers static assets. Map each to a role in this system (Brain host, auth, credential vault, Customization storage, UI hosting) and flag the ones that do not fit.
