# SvelteKit as the edge Worker

Type: research
Status: resolved
Blocked by: none
Research: branch `research/sveltekit-edge-worker`, findings at `.scratch/durable-runners/research/sveltekit-as-edge-worker.md`
Map: [../map.md](../map.md)

## Question

Can SvelteKit with `@sveltejs/adapter-cloudflare` *be* the edge Worker, or must it sit beside a hand-written one? Specifically, with primary sources (SvelteKit and Cloudflare docs/source):

- Can the SvelteKit-built Worker also export the Brain's Durable Object class (custom entry / `wrangler` `main` wrapping the adapter output), or does the Brain need its own Worker reached by `script_name` binding or service binding? Cost of each for routing by `idFromName(userId)`.
- Do SvelteKit hooks and endpoints see `platform.env` bindings (DO namespace, Worker Loader, R2, Static Assets) and `ctx.waitUntil`?
- Can a `+server.ts` endpoint stream a request body upstream without buffering (the [Session-branch Git proxy](29-session-branch-git-proxy.md) relays `git-receive-pack` and inspects commands before pack bytes), and pass through SSE and WebSocket upgrades to a DO unchanged?
- Can non-SvelteKit routes (GitHub sign-in callback, Git proxy, OAuth callback broker) bypass SvelteKit's router cheaply, e.g. a wrapper `fetch` that dispatches before `server.respond`?
- How do static assets, a client-only (`ssr = false`) app shell, and a PWA service worker interact with `adapter-cloudflare` vs `adapter-static` on Workers Static Assets?
- Workerd/Node-compat flags and bundle-size limits that bite either way.

Context: [PWA feature scope and UI approach](15-pwa-feature-scope.md) moved the stack choice (`adapter-static` + hand-written Worker vs `adapter-cloudflare`) into [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md); this ticket supplies its facts.

## Answer

`adapter-cloudflare` can't cleanly *be* the edge Worker: it overwrites Wrangler's `main`, generates a default-`fetch`-only module, offers no custom entry, and its docs say DOs needing custom class exports aren't supported. So exporting the Brain beside it needs an unsupported post-build wrapper, or a separate Brain Worker via `script_name`. Its generated worker drops the real `ctx` (no `platform.env`/`waitUntil`; bindings come from `cloudflare:workers` `env`), and WebSocket pass-through from a `+server.ts` is unverified. Request-body streaming and SSE work in principle. The service worker/PWA output is the same under either adapter. Recommendation: `adapter-static` on Static Assets beside a hand-written gateway Worker that owns sign-in, the Git proxy, WebSockets and OAuth callbacks. A screen-shaped API is still possible in that Worker without SvelteKit's server. Limits: 64 MiB bundle, 1 s startup, 128 MB memory. Full findings: [research/sveltekit-as-edge-worker.md](../research/sveltekit-as-edge-worker.md).
