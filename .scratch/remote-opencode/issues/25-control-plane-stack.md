# Control plane stack

Type: grilling
Status: open
Blocked by: 06
Map: [../map.md](../map.md)

## Question

Graduated from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md), where the User settled only that the PWA is SvelteKit and asked for the stack to be discussed in depth separately. Settle:

- **App shape:** static SvelteKit (`adapter-static`) beside a hand-written gateway Worker, as durable-runners 19 and 30 chose, or something else. Component and styling choices (durable-runners 15 picked Tailwind v4 and shadcn-svelte).
- **Client:** `@opencode/client` in the browser at `/api/oc` behind the allowlist from [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md#answer), or a thinner layer. How it is pinned to the Brain's OpenCode release.
- **Live updates:** SSE only while visible, reconnect, 5xx backoff, re-fetch after `server.connected` (ticket 05), or a cursor (`session.log?after=<seq>`).
- **Where product routes live:** the round-1 proposal was no Brain Durable Object; the Worker's own routes cover only what it must do itself (Brain Move and Rebuild through the Sprites API, previews, the MCP login callback, sending Web Push with the VAPID key), and everything else (Projects, Sandboxes, Secrets, Config repos, Blueprints, the repo picker through the `gh` Connector, presence, push subscriptions) is Brain plugin RPC at `/srv/brain`. Presence was proposed on the Brain because KV's eventual consistency doesn't suit a 30 s heartbeat and the Brain is awake whenever the PWA is visible.
- **Testing and deploy:** how the PWA and Worker are built, tested and released, and how that relates to Brain releases.

## Comments
- 2026-10-16, from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md#answer): fixed inputs. Cloudflare Access guards `/api/*` and `/auth/login` on a subdomain of the User's zone, with the shell, manifest, icons and MCP callback public. The Worker verifies `Cf-Access-Jwt-Assertion`, and `workers.dev` is off. Requests carry `X-Requested-With` to get a 401 on expiry, so the event stream must be read over `fetch`, not `EventSource`. The PWA makes its own Sign-in id. The screens and the Session views rebuilt on `@opencode/client` are settled in ticket 06.
