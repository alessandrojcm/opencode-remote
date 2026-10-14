# Browser-to-Brain API contract

Type: grilling
Status: resolved
Blocked by: 09, 10, 15, 30
Map: [../map.md](../map.md)

## Question

Which OpenCode routes does the authenticated Worker facade expose to the PWA (and which product routes does it add for Projects, Devbox status, Customizations, credentials)? How does the PWA stay consistent: SSE vs hibernatable WebSocket, a durable event cursor (experimental session log?) vs re-fetch on reconnect?

## Comments

- From [Auth and User isolation](10-auth-and-user-isolation.md): a same-origin, HMAC-signed `HttpOnly` cookie authenticates every request, including SSE and WebSocket upgrades. Tokens never go in URLs. A strict `Origin` check applies to state-changing requests and WebSocket upgrades. The Worker sets `x-user-id`, and the Brain checks it against its stored owner. The facade must not forward raw OpenCode routes; this ticket sets the allowlist.
- From [PWA feature scope and UI approach](15-pwa-feature-scope.md): this ticket also decides the **PWA stack**: SvelteKit `adapter-static` (client-only, on the edge Worker's Static Assets, beside a hand-written Worker) vs `adapter-cloudflare` (SvelteKit *is* the edge Worker, server `load`/endpoints talk to the Brain). The choice follows the contract shape: direct, path-preserving OpenCode routes used via `@opencode/client` in the browser favour static; a screen-shaped product API (BFF) favours `adapter-cloudflare`. Facts come from [SvelteKit as the edge Worker](30-sveltekit-as-edge-worker.md). `@opencode/client`'s promise client is browser-safe (plain `fetch`, `baseUrl` keeps a path prefix; only `service.ts` imports `node:fs`).
- From [PWA feature scope and UI approach](15-pwa-feature-scope.md): the contract must serve the six screens listed there (data per screen in its Answer). It also needs: push-subscription register/delete routes tied to the Sign-in; a "viewing Session X, visible" presence signal from the PWA with a staleness timeout, so the Brain can skip pushes; Devbox state and checkpoint-failed actions (*Retry*, *Destroy anyway*); the read-only Customization list with load status/errors; onboarding checklist state. The proposal to keep OpenCode's paths under a prefix like `/api/oc/...`, so `@opencode/client` works unchanged, is open for this ticket to decide.
- Facts (V2 source, `packages/protocol/src/groups/*`, `packages/server/src/event-feed.ts`, `handlers/event.ts`): the only live stream is the global SSE `GET /api/event`. It is live-only: a `server.connected` frame, a 15 s heartbeat, no cursor. `GET /api/experimental/session/:id/log?after=<seq>&follow=true` is a resumable per-Session SSE log of *durable* events only; text, reasoning and tool-progress `Delta`s are ephemeral and never in it. Workerd enables event persistence. There are no WebSocket event routes (PTY only). `x-opencode-directory` selects the Project. `credential.list` returns secret values. Plugins can expose `POST /api/rpc/:rpcID/:method`. `session.view` only marks an idle transition as seen; it isn't presence.
- Grilling round 1 (user), Q1: **path-preserving passthrough plus product routes, served by a hand-written gateway Worker with the PWA on `adapter-static`**. The user's alternative was SvelteKit's server (`adapter-cloudflare`) as the proxy: `hooks.server.ts` for auth and a catch-all `/api/oc/[...path]/+server.ts` forwarding to the Brain. It protects the same way, but needs the Brain in a second Worker (`script_name`), and SSE and Git streaming through `server.respond` would need verifying. Rejected for fewer moving parts. `@opencode/client` in the browser holds no secrets; protection lives entirely in the gateway (cookie, Origin, allowlist, trusted `x-user-id`) plus the Brain's owner check. The OpenCode server can't run inside a stateless route; it stays in the Brain DO.
- Grilling round 1 (user), Q2–Q9: recommendations accepted. Q3 was challenged ("what is the allowlist for?"). It stays a deny-by-default allowlist rather than a denylist. Reasons: `credential.list` leaks every Secret and key; it limits what a stolen cookie, an XSS hole or prompt-injected content can do; it hides stubbed workerd routes; new upstream routes stay closed until added. It doesn't isolate Users from each other; routing and the owner check do that.

## Answer

**One hand-written gateway Worker passes an allowlisted set of OpenCode routes through unchanged, beside a few product routes. The PWA is a static SvelteKit app using `@opencode/client`. Live updates come over SSE, and the PWA re-fetches on reconnect.**

**Stack and layout**
- SvelteKit with `adapter-static` and `ssr = false`, served from the gateway Worker's Static Assets (SPA fallback; `run_worker_first` only for `/api/*`, `/auth/*`, `/git/*`). No `adapter-cloudflare`.
- One Worker script: `export default { fetch }` (the gateway) plus `export class Brain`. The Brain is reached with `idFromName(userId)`. Product code isn't split into a second Worker.
- `@opencode/client` runs in the browser with `baseUrl: "/api/oc"`. It holds no secrets. All protection is in the gateway and the Brain.

**URL space**

| Path | Owner | Purpose |
|---|---|---|
| `/` and assets | Static Assets | PWA, app shell |
| `/auth/github/*` | gateway | GitHub App sign-in, callback, sign-out |
| `/api/oc/<opencode path>` | gateway → Brain → OpenCode | allowlisted OpenCode routes; the gateway strips the `/api/oc` prefix and the rest of the path is unchanged |
| `/api/app/*` | gateway → Brain DO class | product routes (below) |
| `/api/gh/repos` | gateway | repos in the User's GitHub App installation (the App key lives in the gateway) |
| `/git/*` | gateway | Session-branch Git proxy (Devbox only, capability token) |

**Gateway pipeline** (every `/api/*` request): verify the signed cookie (401); strict `Origin` check on state-changing requests and upgrades (403); strip client-sent identity headers and set `x-user-id` and `x-sign-in-id` from the cookie; for `/api/oc/*`, match `METHOD + path pattern` against the allowlist (404 otherwise) and check that `x-opencode-directory` matches `^/projects/[^/]+/[^/]+$` (shape only; installation membership is checked at *Add Project*); then `stub.fetch` with the body and response streamed straight through. The Brain checks `x-user-id` against its stored owner, then sends `/api/app/*` to product handlers and everything else to the OpenCode fetch handler.

**Allowlist** (deny by default; one table module enforced only in the gateway, since the Brain is reachable only through its binding)
- Allowed: `session.list/get/create/update/remove/messages/message/prompt/interrupt/switchModel/switchAgent/view`, `session.inbox.*`, `session.permission.list/reply`, `session.form.list/get/reply`, `permission.request.list`, `model.list/default`, `provider.list/get`, `project.list`, `integration.list/get/connect.key`, `integration.command.*` (device flows), `credential.create/update/activate/remove`, read-only `skill/agent/command/plugin/mcp.list` (for the Customization list), `config.get`, `event.subscribe`, `server.info`.
- Denied, among others: `credential.list` (it returns secret values; Secrets are write-only), `fs.*`, `pty.*`, `persistent-pty.*`, `shell.*`, `session.shell`, `vcs.*`, `worktree.*`, `debug.*`, `migration.*`, `generate.text`, `config.update`, `mcp.add/remove/connect/disconnect`, `session.import/export/fork/move/revert.*/diff/environment`, `server.pair`, `server.connect`, `integration.oauth.*` (until [OAuth callback broker](22-oauth-callback-broker.md)), and `rpc.call`.
- Adding an entry is a deliberate change. An OpenCode upgrade never widens the surface by itself.

**Product routes** (`/api/app/*`, handled in the Brain DO class before OpenCode, calling the Workspace driver and credential store in-process; small product state such as owner id, push subscriptions, presence and Namespace `login_id` lives in DO key-value storage, never in OpenCode's tables)
- `GET /devbox/:sessionID` for state; `POST /devbox/:sessionID/retry` and `/destroy-anyway` for checkpoint failures.
- `PUT /presence {sessionID | null}`: sent when the visible screen changes and every 30 s while visible; stale after 60 s. The Brain skips a push for a Session that a Sign-in has fresh presence on.
- `PUT /push` and `DELETE /push`: one Web Push subscription per Sign-in, keyed by `x-sign-in-id`.
- `GET /onboarding`: checklist state.
- `POST /namespace/link` and `GET /namespace/link`: start Link Namespace and poll it; plus the pasted-token fallback.
- `GET /secrets` (names only), `PUT /secrets/:name`, `DELETE /secrets/:name`: values are write-only.
- Customization load status/errors, and the provisioning proposal screen's routes, are added here by [Customization activation contract](18-customization-activation-contract.md) and [Provisioning agent](28-provisioning-agent.md).

**Sign-in id**: the signed cookie becomes `{userId, signInId, exp}`. `signInId` is random at sign-in, and the gateway forwards it as `x-sign-in-id`. It's still stateless. Sign-out deletes that Sign-in's push subscription and presence.

**Live transport and consistency**
- SSE: the PWA opens `/api/oc/api/event` (OpenCode's global, live-only stream) while the page is visible and closes it on `visibilitychange` → hidden. The gateway relays it with `stub.fetch`. An open stream keeps the Brain awake (~$0.14 per day for a tab left visible all day); that's acceptable for one User.
- Consistency: connect first, wait for `server.connected`, then re-fetch the current screen's data (the open Session's messages, the Session list, Devbox state), and apply live events on top. No event cursor in the slice.
- Deferred to fog: a hibernatable WebSocket, and resuming with the experimental `session.log?after=<seq>` cursor.

**Rejected**: SvelteKit's server (`adapter-cloudflare`) as the proxy, with auth in `hooks.server.ts` and a catch-all forwarding route. It protects equally well, but it needs the Brain in a second Worker and unverified SSE and Git streaming through `server.respond`. A screen-shaped BFF was also rejected: it means our own types for every screen, for no gain over the typed client.
- Amended by [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): move `fs.*` (all, including write), `vcs.*` reads, `session.diff` and `session.revert.*` from denied to allowed. `pty.*`, `persistent-pty.*`, `shell.*` and `session.shell` stay denied. Add a product route (or gateway route) that serves read-only file, tree and compare data from the last checkpoint via the GitHub App when no Devbox is running.
- Amended by [OAuth callback broker](22-oauth-callback-broker.md): add the MCP OAuth start-connect, status and cancel routes to the allowlist; `complete` stays denied (gateway-internal). Add gateway routes `GET /oauth/callback` and `GET /oauth/client.json`. Provider OAuth is limited to device-flow methods.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): drop the start/poll Link Namespace routes. The slice only needs a route to submit a pasted Namespace token (validate it with a cheap list call, store it in the credential table) and one to read its status. The CLI sign-in flow is undocumented.
- From [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md): the allowlisted `fs.*` routes address a Location by directory only (`Location.PublicRef` has no `workspaceID`), so in OpenCode 2.0.25 they reach the bare Location, not the Session's Devbox. [Addressing a Devbox-placed Session's files from the PWA](43-devbox-placed-location-addressing.md) looks for the seam.
