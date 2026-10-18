# Control plane stack

Type: grilling
Status: resolved
Blocked by: 06
Map: [../map.md](../map.md)

## Question

Graduated from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md), where the User settled only that the PWA is SvelteKit and asked for the stack to be discussed in depth separately. Settle:

- **App shape:** static SvelteKit (`adapter-static`) beside a hand-written gateway Worker, as durable-runners 19 and 30 chose, or something else. Component and styling choices (durable-runners 15 picked Tailwind v4 and shadcn-svelte).
- **Client:** `@opencode/client` in the browser at `/api/oc` behind the allowlist from [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md#answer), or a thinner layer. How it is pinned to the Brain's OpenCode release.
- **Live updates:** SSE only while visible, reconnect, 5xx backoff, re-fetch after `server.connected` (ticket 05), or a cursor (`session.log?after=<seq>`).
- **Where product routes live:** the round-1 proposal was no Brain Durable Object; the Worker's own routes cover only what it must do itself (Brain Move and Rebuild through the Sprites API, previews, the MCP login callback, sending Web Push with the VAPID key), and everything else (Projects, Sandboxes, Secrets, Config repos, Blueprints, the repo picker through the `gh` Connector, presence, push subscriptions) is Brain plugin RPC at `/srv/brain`. Presence was proposed on the Brain because KV's eventual consistency doesn't suit a 30 s heartbeat and the Brain is awake whenever the PWA is visible.
- **Testing and deploy:** how the PWA and Worker are built, tested and released, and how that relates to Brain releases.

## Answer

**Runtime/package-manager update, 2026-10-18:** the User chose Node for the Brain
and development tooling, and pnpm for workspaces and dependency installation.
This supersedes the Bun choice below; Vite+ and the four package boundaries
remain. Ticket 26 verifies authenticated OpenCode embedding on Node; the current
[spec](../spec.md) carries this runtime choice. Earlier grilling comments remain
the historical decision record.

Resolved 2026-10-16 by grilling (one session, six rounds). **One Cloudflare Worker serves a static SvelteKit PWA and a thin gateway written in Effect. All product state and routes live on the Brain as plugin RPC. The repo is one Vite+ monorepo on Bun. Alchemy manages the Cloudflare side as IaC, and runtime Sprites calls go through `@fly/sprites` behind an Effect service.**

1. **App shape:** one Worker. It serves SvelteKit built with `adapter-static` (`ssr = false`) from Static Assets, with an SPA fallback and `run_worker_first` for `/api/*`, `/auth/*` and `/oauth/*`, beside a hand-written gateway (durable-runners 30). The PWA needs no server. The Worker is the only gateway, because it holds the Sprites tokens and OpenCode's password, verifies Access, enforces the allowlist, runs Brain Move and Rebuild while the Brain is gone, and is the MCP callback's fixed address. Fronting the Brain with `cloudflared` would keep it awake (ticket 05).
2. **Effect wherever it fits:**
   - **Brain:** Effect already.
   - **Worker:** Effect 4's `HttpRouter.toWebHandler` serves the routes, the Access JWT check, the allowlist, the SSE relay and Sprites calls. Only the WebSocket upgrade paths (the Pty, previews, Sprites exec) are plain `fetch` code, because that bridge can't upgrade.
   - **PWA:** one app-wide `ManagedRuntime` holds the services (the OpenCode client through `@opencode/client`'s `effect` entry, Brain RPC, the event stream and presence). Thin `.svelte.ts` rune stores mirror them, and components never touch Effect. There are no official Svelte bindings, so a small `effectState` helper comes only if the stores start repeating themselves.
   - **Pinning:** Effect 4's `http`, `http-api` and `rpc` modules are marked unstable, so Effect is pinned with OpenCode's version.
3. **UI:** Svelte 5 runes, Tailwind v4, shadcn-svelte, sanitised markdown, Shiki loaded lazily, and **ghostty-web** (`coder/ghostty-web`) for the Pty terminal, loaded lazily.
4. **Client and pinning:** `@opencode/client` in the browser at `baseUrl: "/api/oc"`, with a `fetch` wrapper that adds `X-Requested-With` and turns a 401 into "Signed out". On 2.0.31 the root entry has no `node:*` imports, `ClientOptions` takes `fetch` and `headers`, and `event.subscribe` runs over that `fetch` with an `AbortSignal`. The lockfile pins the client to the exact version of the Brain's embedded OpenCode, CI checks that they match, and the PWA compares `server.info`'s version at startup and shows a mismatch bar.
5. **Live updates:** the global event stream is open only while the page is visible. The PWA reconnects when it ends, retries 5xx with backoff capped at 10 s, and re-fetches after `server.connected`. An Effect service seeds from fetches, patches from events and resets on reconnect. No TanStack Query and no cursor; `session.log?after=<seq>` is still experimental and stays in the fog.
6. **Where product routes live:** no Durable Object, and nothing of record in KV or anywhere else on Cloudflare.
   - **The Worker's own routes:** Brain Move and Rebuild through the Sprites API, previews, the MCP login callback, and the Sprite-URL cache.
   - **Everything else is Brain plugin RPC at `/srv/brain`:** Projects, Sandboxes, Secrets, Config repos, Blueprints, the repo picker, presence and push subscriptions. A shared contracts package of `Rpc.Definition`s (Effect Schema) types it for the PWA.
   - **Web Push:** the Brain sends it itself, with a VAPID key in fnox. That needs no credential from the Brain to the Worker, but the egress allowlist has to admit the push services.
   - **Sign-in id:** the PWA keeps it in `localStorage` and sends it as `x-sign-in-id`.
7. **Allowlist:** a hand-written table in the Worker's code, for OpenCode routes and for the `<plugin id>/<method>` pairs plugin RPC may call at `/srv/brain`. It isn't derived from the contracts, and every entry is a deliberate change.
8. **Service worker:** a hand-written SvelteKit `src/service-worker.ts`. It caches only the shell and handles `push` and `notificationclick`. No Workbox.
9. **Repo and tooling:** one monorepo with Bun workspaces (`pwa/`, `worker/`, `brain/`, `contracts/`), run with **Vite+** (Vite 8, Rolldown, Vitest 5, Oxlint, Oxfmt, `vp run` with a local cache) in place of Turborepo. Tests: Vitest; the Cloudflare Vitest integration for the Worker (`@cloudflare/vitest-plugin`, since the pool package expects Vitest 4); Playwright against a local seams server.
10. **IaC: Alchemy v2 (beta, pinned exactly), for the Cloudflare side only:**
    - **Managed:** the Worker and its assets, the custom domain, `workersDev: false`, secrets, and the Access application, policy and GitHub identity provider.
    - **State:** Alchemy's Cloudflare state store.
    - **Fallback:** Wrangler plus a README.
    - **Why Sprites stay out:** Alchemy reconciles only at deploy time through its CLI. Its apply engine can't run in workerd, and its Fly support needs an org token (`FLY_API_TOKEN`, from which it mints its own Sprites bearer), which ticket 04 rules out.
11. **Runtime Sprites calls:** one Effect `Sprites` service in a shared package, used by the Worker (Brain Move and Rebuild) and by `brain.lifecycle` (Sandbox create, Reset and destroy), and wrapping `@fly/sprites` (0.2.3; labels supported) with a restricted Bearer token.
    - **In the Worker, two adjustments:**
      - **A bundler alias:** the SDK reads `../package.json` through `createRequire(import.meta.url)` to build its `User-Agent`. That read survives bundling (checked with esbuild) and throws in workerd, so the alias replaces it with a constant.
      - **Our own exec path:** the SDK's WebSockets pass `headers` to the `WebSocket` constructor, which workerd ignores. So exec goes through our own `fetch` upgrade.
    - **Gaps:** anything else the SDK lacks comes from a client generated from `api.sprites.dev/openapi.json`. That spec (0.1.12) leaves labels out of create and update, so those schemas are added by hand.
12. **Releases:** GitHub Actions deploys the PWA and the Worker together. The Brain releases first, and RPC changes stay additive for one release. How a Brain release ships stays in the map's "Releasing to the Brain" item.
13. **Environments and local dev:** production only, plus a local dev stage. Dev and tests verify JWTs signed by a local test key, and nothing turns auth off. The Worker relays to a seams server on the laptop.

**To check on the first build:**
- Static SvelteKit under Vite 8 and Rolldown ([vite-plugin-svelte#1143](https://github.com/sveltejs/vite-plugin-svelte/issues/1143) is still open; one user reports it works).
- Worker tests under Vitest 5.
- The Cloudflare Vite plugin under `vp` ([workers-sdk#16150](https://github.com/cloudflare/workers-sdk/issues/16150)).
- `@fly/sprites` on Bun and, with the alias, in workerd.
- Alchemy's Access resources against the real zone.

## Comments
- 2026-10-16, from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md#answer): fixed inputs. Cloudflare Access guards `/api/*` and `/auth/login` on a subdomain of the User's zone, with the shell, manifest, icons and MCP callback public. The Worker verifies `Cf-Access-Jwt-Assertion`, and `workers.dev` is off. Requests carry `X-Requested-With` to get a 401 on expiry, so the event stream must be read over `fetch`, not `EventSource`. The PWA makes its own Sign-in id. The screens and the Session views rebuilt on `@opencode/client` are settled in ticket 06.
- 2026-10-16, grilling round 1 (the User's answers):
  - **App shape:** one Worker that serves static SvelteKit (`adapter-static`, `ssr = false`) from Static Assets, with `run_worker_first` for `/api/*`, `/auth/*` and `/oauth/*`, beside a hand-written gateway `fetch` that uses a route table and no Hono (durable-runners 30).
  - **UI:** Svelte 5 runes, Tailwind v4, shadcn-svelte, sanitised markdown and Shiki loaded lazily (durable-runners 15). The terminal is **ghostty-web** (`coder/ghostty-web`, 0.4.0, Ghostty's VT parser in WebAssembly), loaded lazily on the terminal tab; the User wants to try it in place of xterm.js.
  - **Client:** `@opencode/client` (promise entry) in the browser at `baseUrl: "/api/oc"`, with a `fetch` wrapper that adds `X-Requested-With` and turns a 401 into "Signed out". Checked on 2.0.31: the root entry imports no `node:*` (only the `service` subpaths do), `ClientOptions` takes `fetch` and `headers`, and `event.subscribe` runs over that `fetch` with an `AbortSignal`. `effect@4.0.1` is a peer dependency. Pinned: the lockfile holds `@opencode/client` at the exact version of the Brain's embedded OpenCode, CI checks that they match, and the PWA compares `server.info`'s version at startup and shows a mismatch bar.
  - **Live updates:** the global event stream is open only while the page is visible. The PWA reconnects when it ends, retries 5xx with backoff capped at 10 s, and re-fetches the current screen after `server.connected`. No cursor; `session.log?after=<seq>` (still `/api/experimental/...`, per Session) stays in the fog.
  - **Product routes and state:** no Durable Object and nothing of record in KV. The Worker's own routes cover Brain Move and Rebuild through the Sprites API, previews, the MCP login callback and the Sprite-URL cache. Everything else, presence and push subscriptions included, is Brain plugin RPC at `/srv/brain`, typed for the PWA by a shared contracts package. **The Brain sends Web Push itself** with a VAPID key in fnox. That needs no credential from the Brain to the Worker, but the egress allowlist has to admit the push services, and ticket 07's question becomes keeping the VAPID key out of the agent's easy reach. The Sign-in id sits in the PWA's `localStorage` and travels as `x-sign-in-id`.
  - **Repo and tests:** one product monorepo (`pwa/`, `worker/`, `brain/`, `contracts/`). Vitest, `@cloudflare/vitest-pool-workers` and Playwright against a local seams server. GitHub Actions deploys the PWA and Worker together with `wrangler deploy`. The User would rather try Turborepo than plain Bun workspaces (round 2).
- 2026-10-16, grilling rounds 2 and 3 (the User's answers):
  - **Monorepo:** Bun workspaces. The User chose Turborepo in round 2, then **Vite+** (VoidZero, MIT, stable 1.3.0: Vite 8, Rolldown, Vitest 5, Oxlint, Oxfmt, tsdown, and `vp run` with a local cache) in round 3, which takes over Turborepo's task-runner role. [vite-plugin-svelte#1143](https://github.com/sveltejs/vite-plugin-svelte/issues/1143) is still open and warns about Rolldown's dead-code elimination and server output. The User relies on a report that Vite 8 runs with current SvelteKit without problems. The server-output issue matters little for a static, client-only build; larger bundles may still happen. Still to check on the first build: Worker tests under Vitest 5 (`@cloudflare/vitest-pool-workers` 0.23 expects Vitest 4; `@cloudflare/vitest-plugin` 1.4 accepts 5) and the Cloudflare Vite plugin under `vp` ([workers-sdk#16150](https://github.com/cloudflare/workers-sdk/issues/16150) breaks `cf dev`).
  - **Effect wherever it fits:** the Brain (already Effect), the Worker and the PWA's services and client calls (`@opencode/client`'s `effect` entry). In the Worker, Effect 4's `HttpRouter.toWebHandler` serves the routes and streams SSE. WebSocket upgrades (the Pty, previews) can't pass through that bridge, so only those paths are plain `fetch` code. Effect 4 is GA, but its `http`, `http-api` and `rpc` modules are marked unstable, so pin it with OpenCode's version. Effect has no Svelte bindings (Atom covers React, Solid and Vue only), so the UI layer is still open (round 4).
  - **Release order:** the Brain releases first, and RPC changes stay additive for one release. The `server.info` mismatch bar covers the rest.
  - **Allowlist stays in code:** a hand-written table in the Worker for OpenCode routes and for the `<plugin id>/<method>` pairs plugin RPC may call at `/srv/brain`. It isn't derived from the contracts package, and every entry is a deliberate change.
  - **Environments and local dev:** production only, plus a local dev stage. Dev and tests verify JWTs signed by a local test key; nothing turns auth off. The Worker relays to a seams server on the laptop.
  - **Web server:** no server for the PWA (static assets). The Worker is the only gateway, because it holds the Sprites tokens and OpenCode's password, verifies Access, enforces the allowlist, runs Brain Move and Rebuild while the Brain is gone, and is the MCP callback's fixed address. Fronting the Brain directly with `cloudflared` would keep it awake (ticket 05: an open connection counts as activity).
- 2026-10-16, grilling round 4 (the User agreed):
  - **PWA UI layer:** one app-wide `ManagedRuntime` holds the Effect services (the OpenCode client, Brain RPC, the event stream with its reconnects, backoff and re-fetch, and presence). Thin `.svelte.ts` rune stores run them and expose `$state`, and components never touch Effect. A small `effectState` helper comes only if the stores start repeating themselves. `svelte-effect-runtime` is out.
  - **PWA state:** the Effect service seeds from fetches, patches from events and resets on `server.connected`; the stores mirror it. No TanStack Query.
  - **Service worker:** a hand-written SvelteKit `src/service-worker.ts` that caches only the shell and handles `push` and `notificationclick`. No Workbox or `@vite-pwa`.
