# Browser-to-Brain API contract

Type: grilling
Status: open
Blocked by: 09, 10, 15, 30
Map: [../map.md](../map.md)

## Question

Which OpenCode routes does the authenticated Worker facade expose to the PWA (and which product routes does it add for Projects, Devbox status, Customizations, credentials)? How does the PWA stay consistent: SSE vs hibernatable WebSocket, a durable event cursor (experimental session log?) vs re-fetch on reconnect?

## Comments

- From [Auth and User isolation](10-auth-and-user-isolation.md): a same-origin, HMAC-signed `HttpOnly` cookie authenticates every request, including SSE and WebSocket upgrades. Tokens never go in URLs. A strict `Origin` check applies to state-changing requests and WebSocket upgrades. The Worker sets `x-user-id`, and the Brain checks it against its stored owner. The facade must not forward raw OpenCode routes; this ticket sets the allowlist.
- From [PWA feature scope and UI approach](15-pwa-feature-scope.md): this ticket also decides the **PWA stack**: SvelteKit `adapter-static` (client-only, on the edge Worker's Static Assets, beside a hand-written Worker) vs `adapter-cloudflare` (SvelteKit *is* the edge Worker, server `load`/endpoints talk to the Brain). The choice follows the contract shape: direct, path-preserving OpenCode routes used via `@opencode/client` in the browser favour static; a screen-shaped product API (BFF) favours `adapter-cloudflare`. Facts come from [SvelteKit as the edge Worker](30-sveltekit-as-edge-worker.md). `@opencode/client`'s promise client is browser-safe (plain `fetch`, `baseUrl` keeps a path prefix; only `service.ts` imports `node:fs`).
- From [PWA feature scope and UI approach](15-pwa-feature-scope.md): the contract must serve the six screens listed there (data per screen in its Answer). It also needs: push-subscription register/delete routes tied to the Sign-in; a "viewing Session X, visible" presence signal from the PWA with a staleness timeout, so the Brain can skip pushes; Devbox state and checkpoint-failed actions (*Retry*, *Destroy anyway*); the read-only Customization list with load status/errors; onboarding checklist state. The proposal to keep OpenCode's paths under a prefix like `/api/oc/...`, so `@opencode/client` works unchanged, is open for this ticket to decide.
