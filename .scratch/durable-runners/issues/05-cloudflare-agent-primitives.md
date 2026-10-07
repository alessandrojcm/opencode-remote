# Cloudflare agent primitives catalogue

Type: research
Status: resolved
Blocked by: none
Research: branch `research/cloudflare-agent-primitives`, findings at `.scratch/durable-runners/research/cloudflare-agent-primitives.md` on that branch
Map: [../map.md](../map.md)

## Question

Which Cloudflare primitives are relevant, and what does each offer, cost, and limit? Cover: Agents SDK (Agent class, state, scheduling, WebSockets/hibernation), Durable Objects (SQLite limits, alarms, CPU/duration limits for long agent turns, outbound fetch/WebSocket limits), Workflows, Artifacts, Secrets Store, Workers KV/R2/D1, Cloudflare Access and Zero Trust for auth, Worker Loader / Dynamic Workers, Sandbox SDK / Containers (as a comparison point to Namespace), AI Gateway, and PWA hosting via Workers static assets. Map each to a role in this system (Brain host, auth, credential vault, Customization storage, UI hosting) and flag the ones that do not fit.

## Answer

Host the Brain as `@opencode/sdk/workerd` directly in a SQLite-backed DO (10 GB per object, 30 s CPU per invocation (configurable to 5 min), unlimited wall time while a caller is connected, 6 concurrent outbound connections), not on the Agents SDK, which duplicates OpenCode's Session model. Use DO alarms for idle/lifecycle checks; use Workflows only for finite cleanup/provisioning retries. Cloudflare Access can gate the edge, but per-User authorization stays in the app. **Secrets Store doesn't fit per-User credentials** (open beta: one store, 100 secrets per account). Keep authoritative state in DO SQLite, use R2 for blobs, D1 only for future shared data, and KV not at all. Artifacts is beta. Dynamic Workers cost $0.002 per worker-day per unique worker. Host the PWA plus routing Worker on Workers Static Assets. AI Gateway is an optional BYOK observability/budget layer. Cloudflare Sandbox/Containers could replace Namespace, but that conflicts with the Namespace constraint. Full findings: [research/cloudflare-agent-primitives.md](../research/cloudflare-agent-primitives.md).

## Comments

- [Credential storage and injection](13-credential-storage-and-injection.md) must pick an encrypted per-User store (not Secrets Store).
- Use hibernatable WebSockets/SSE for UI connections so idle clients don't bill DO duration — relevant to [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md).
- Superseded in part by [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): Artifacts is now **in** the slice, as a per-Session store for OpenCode snapshot refs. GitHub stays the source of truth for code.
