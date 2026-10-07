# Map: OpenCode Durable Runners

Label: wayfinder:map

## Destination

A buildable spec for a minimal end-to-end slice: a User signs into a Svelte PWA on Cloudflare, picks a Project, and starts a Session; the Brain (OpenCode V2 in a Durable Object) runs the agent loop and executes tools on a throwaway Devbox in Namespace built from the Project's Blueprint; the Session survives the User's device going away; Customizations (skills and plugins written by the User or by the agent itself) work as in vanilla OpenCode: global ones persist in the Brain, Project ones in the Project's repo. Built for one User, but with per-User data isolation so others can use it later.

## Notes

- Domain glossary: `CONTEXT.md` (User, Project, Session, Brain, Devbox, Blueprint, Customization). Use those terms.
- Every grilling session uses `/grilling` and `/domain-modeling`; research tickets use `/research` and cite primary sources (OpenCode V2 source is the `opencode` project reference, branch `v2`).
- Hard constraints: the Brain lives in a Durable Object, fully detached from Devboxes. At most one Devbox per Session at a time: stopped when idle, destroyed after a User-set idle time (after a WIP checkpoint); it never outlives its usefulness.
- Code persists by committing and pushing to the version control system the Project was cloned from (GitHub for now). The Devbox gets that host's credentials.
- Self-modification is a core goal, not optional: losing it would be a big downgrade from OpenCode V2. Agent-written plugins (TypeScript + npm deps) must go live without a redeploy, as on Bun. This is a deliberate stress test of Cloudflare's runtime-code primitives (Worker Loader, DO storage, Artifacts); don't settle for skills-only or a redeploy pipeline without proving the harder path fails.
- Model providers: whatever OpenCode supports, bring-your-own credentials per User.
- Prefer a Cloudflare agent primitive (Agents SDK, Artifacts, Workflows, Secrets Store, Access, Worker Loader, …) when it fits; say why when we don't use one.
- Execution override: `prototype` and `task` tickets may produce throwaway spike code on `spike/<name>` branches. Production building happens after the map.
- Known starting fact: `@opencode/sdk/workerd` officially boots OpenCode V2 in a DO on DO SQLite with eviction recovery; FileSystem, FileSystemSearch, Pty and process spawn are stubbed "until a remote sandbox backs them", Vcs/Snapshot are no-ops, plugins are precompiled-only, stdio MCP is unavailable (`packages/server/src/workerd.ts`).
- Tracker: local markdown under `.scratch/durable-runners/` (see "Wayfinding operations" in the local tracker convention).

## Decisions so far

<!-- one line per closed ticket: [title](issues/NN-slug.md) — gist -->

- [Namespace Devbox API capabilities](issues/01-namespace-devbox-api.md) — full lifecycle/exec/file/PTY coverage over a Connect HTTP API; Node SDK not proven on workerd; delete wipes storage; $0.004/Devbox Minute; scoped token, no Cloudflare OIDC yet
- [OpenCode V2 remote execution seam](issues/02-opencode-remote-execution-seam.md) — a Namespace Workspace driver per Session covers file tools and command spawning; Shell, Pty, FileSystem endpoints, Vcs and Snapshot need replacements that the Promise SDK can't inject
- [Runtime-mutable storage for self-modification in a DO](issues/03-do-runtime-filesystem-self-modification.md) — no durable DO filesystem; DO SQLite + R2 (Artifacts optional) as store; skills loadable via a bridge plugin, self-written plugins can't be imported into the Brain isolate (no eval, fixed module graph); Worker Loader is the path to stress-test
- [Reuse OpenCode's web UI or build a Svelte client](issues/04-opencode-ui-reuse.md) — build a Svelte PWA on the OpenCode HTTP API behind an authenticated facade; OpenCode's Solid UI isn't reusable
- [Cloudflare agent primitives catalogue](issues/05-cloudflare-agent-primitives.md) — OpenCode workerd in a plain SQLite DO (not Agents SDK), DO alarms for lifecycle, Access only as edge gate, Secrets Store unfit for per-User secrets, Static Assets for the PWA
- [Provider and MCP auth in the workerd profile](issues/06-provider-and-mcp-auth-in-workerd.md) — credentials sit raw in the Brain's SQLite, not User-partitioned; API keys and device flows work, localhost OAuth (incl. remote MCP OAuth) doesn't; stdio MCP can run on the Devbox
- [Persisting uncommitted Devbox work](issues/07-devbox-workspace-persistence.md) — destroy wipes storage; push a Session WIP branch to GitHub before destroying; idle *stop* would keep files instead
- [Namespace API from workerd](issues/16-namespace-api-from-workerd.md) — lifecycle is unary Connect over `fetch` (private endpoint, support unconfirmed); commands, files and PTY ride a WebSocket gateway as gRPC/HTTP2 and SSH/SFTP; OIDC needs Namespace to register an issuer
- [Workerd remote service composition](issues/17-workerd-remote-service-composition.md) — public SDK can't inject remote services; spike via internal `ServerFetch`/`EmbeddedHost` overrides, product needs an upstream additive replacements option (fork as fallback)
- [Agent-written plugins via Worker Loader](issues/25-worker-loader-for-opencode-plugins.md) — feasible: `@cloudflare/worker-bundler` builds TS + npm at runtime, Worker Loader runs it by content hash, a trusted bridge proxies a narrowed remote-plugin contract into OpenCode; open beta, Workers Paid
- [Config discovery for Brain and Project Customizations](issues/27-config-discovery-for-customizations.md) — add an upstream location-aware `ConfigSource` beneath `Config` that yields global Customizations from the Brain, then Project ones from the Devbox (or a pinned GitHub tree), keeping vanilla precedence; no virtual filesystem, no bridge transform; Project plugins still go through the Worker Loader bridge
- [Durable Object topology and ownership](issues/09-durable-object-topology.md) — one Brain (one OpenCode instance) per User, routed by `idFromName(userId)`; stores only what OpenCode stores (Project = `/projects/<owner>/<repo>`, Devbox = Workspace binding); no Session cap, stress-test it; plugin spike now tests the Brain itself as a Dynamic Worker first
- [Auth and User isolation](issues/10-auth-and-user-isolation.md) — Sign in with GitHub at the edge Worker, operator-only allowlist; user id `github:<numeric id>`; stateless signed `HttpOnly` cookie authenticates API and event stream with `Origin` checks; Brain reachable only via the Worker's DO binding and checks its owner id; no Access, no OpenCode password
- [Devbox lifecycle policy](issues/11-devbox-lifecycle-policy.md) — provisioned at Session creation; User-set idle *stop* (10 min) then *destroy* (2 h) counted from waiting-on-User, after a WIP push; never deleted with unpushed work (retry while stopped); Brain-owned via DO alarms with Namespace timeouts as backstop; agent gets a non-resuming message; UI shows state and rebuilds on send
- [Blueprint definition and authorship](issues/12-blueprint-definition.md) — Blueprints are an immutable, per-User catalogue of Namespace Blueprints shared across Projects; a Project setup (Blueprint choice in global config, startup script in the repo) sits on top; a provisioning agent matches, adapts or creates and the User confirms; stock images plus `initScript` only in the slice
- [Credential storage and injection](issues/13-credential-storage-and-injection.md) — one GitHub App for sign-in and repo access; no app-layer encryption in the slice; Users link their own Namespace workspace via the CLI sign-in flow (pasted scoped token as fallback); per-User Secrets in OpenCode's credential table feed Brain `{env:}`, plugins (all), and Devboxes (declared names, as create and spawn env); the Devbox holds no GitHub token and goes through a Session-branch-only Git proxy
- [Session-branch Git proxy](issues/29-session-branch-git-proxy.md) — feasible: a streaming smart-HTTP relay in the Worker checks receive-pack commands before any pack bytes go upstream; Devbox gets a short-lived HMAC capability; one push capped by Cloudflare's inbound body limit (100 MB on Free/Pro); no LFS; v2 and error behaviour to verify in the skeleton
- [PWA feature scope and UI approach](issues/15-pwa-feature-scope.md) — phone-first Svelte 5 PWA, Tailwind + shadcn-svelte, no OpenCode UI packages; six screens (sign in, onboarding checklist, Projects, Sessions, Session, Settings); read-only Customization list with load status; Web Push in the slice (Brain-sent, one subscription per Sign-in, suppressed by the Brain while the Session is visible); app-shell caching only, no offline queue; stack and transport moved to the API contract
- [SvelteKit as the edge Worker](issues/30-sveltekit-as-edge-worker.md) — `adapter-cloudflare` owns the Worker entry, can't export the Brain DO without an unsupported wrapper, drops `ctx`, WebSocket pass-through unverified; favours `adapter-static` beside a hand-written gateway Worker (a screen-shaped API can still live there)
- [Browser-to-Brain API contract](issues/19-browser-to-brain-api-contract.md) — static SvelteKit PWA on a hand-written gateway Worker that also exports the Brain; `@opencode/client` at `/api/oc` through a deny-by-default route allowlist (no `credential.list`, fs, pty, shell, config writes); product routes `/api/app/*` in the Brain DO class with DO KV state; `signInId` in the cookie; SSE `/api/event` while visible, re-fetch on reconnect, presence heartbeat for push suppression
- [Capabilities deferred from the minimal slice](issues/20-deferred-opencode-capabilities.md) — only the interactive terminal is left out (User uses `devbox ssh`); Shell, Snapshot/revert, Vcs, all FileSystem ops (incl. write) and stdio MCP are required on the Devbox; snapshots persist across Devboxes via a per-Session Artifacts repo; reads fall back to the last checkpoint on GitHub when no Devbox runs, writes and reverts start or rebuild it

## Not yet specified

- **Hosted vs self-hosted distribution**: publish a hosted service, or a repo people deploy to their own Cloudflare + Namespace accounts. Affects auth provider choice and billing. Users already link their own Namespace workspace; an operator-paid alternative is Namespace partner tenants (`EnsureTenantForExternalAccount`, operator-signed ES256 JWT, see [research/namespace-account-linking.md](research/namespace-account-linking.md)). App-layer envelope encryption of credentials and Secrets becomes relevant once the operator isn't the only User ([Credential storage and injection](issues/13-credential-storage-and-injection.md)).
- **Secret scoping**: per-Project Secret overrides; per-plugin Secret scoping and brokered (logged or allowlisted) plugin outbound instead of open internet ([Credential storage and injection](issues/13-credential-storage-and-injection.md)).
- **Auth library and open sign-up**: replacing the hand-rolled GitHub sign-in with Better Auth (or similar), opening sign-up beyond the operator allowlist, and revoking one Sign-in at a time. Revisit with hosted vs self-hosted; the library likely needs shared storage (D1).
- **Cross-User / shared data**: whether anything needs a database beyond each DO's SQLite (Turso, D1). Likely only once there is shared or aggregated data.
- **Richer notifications**: inline *Allow once* / *Reject* buttons on permission notifications (feature-detected; replies from the service worker need their own authentication), per-event notification settings ([PWA feature scope and UI approach](issues/15-pwa-feature-scope.md)).
- **Cost controls**: per-User budgets for Devbox minutes and model spend; what happens when exceeded.
- **Smarter Devbox lifecycle**: beyond the two-tier stop/destroy policy ([Devbox lifecycle policy](issues/11-devbox-lifecycle-policy.md)) — e.g. a *Keep alive* override, pre-warming, per-Project timer overrides, keeping the Devbox awake while the User is connected over `devbox ssh` ([Capabilities deferred from the minimal slice](issues/20-deferred-opencode-capabilities.md)).
- **Per-Project Customization opt-in**: whether a Project can enable or disable specific Customizations.
- **AI Gateway**: routing model traffic through Cloudflare AI Gateway for logging, caching, or limits.
- **Upstream contribution**: proposing the workerd remote-service composition option and the location-aware `ConfigSource` ([Config discovery for Brain and Project Customizations](issues/27-config-discovery-for-customizations.md)) to OpenCode (and tracking #45612, #42184) — a build prerequisite rather than a decision; shape it once the spike shows which services matter.
- **Offline PWA behaviour**: what the app does without a connection.
- **Live transport upgrades**: a hibernatable WebSocket instead of SSE so an idle Brain can sleep, and resuming with the experimental `session.log?after=<seq>` cursor instead of re-fetching long transcripts ([Browser-to-Brain API contract](issues/19-browser-to-brain-api-contract.md)).
- **Faster Devbox boots**: custom Dockerfile images built with `devbox image build` (needs a builder flow and Namespace credentials on a Devbox), per-site image optimisation, Cache Volumes, replacing per-Devbox `initScript` runs ([Blueprint definition and authorship](issues/12-blueprint-definition.md)).
- **Sharing Blueprints between Users**: today each User's catalogue is private.
- **Voice dictation**: describing a Blueprint (and maybe prompting) by voice in the PWA.

## Out of scope

- Cloudflare Sandbox/Containers as the Devbox — Namespace is a fixed constraint (Sandbox as a *plugin runtime* is still explored in [Self-written plugin hot-load spike](issues/26-self-written-plugin-spike.md)) ([Cloudflare agent primitives catalogue](issues/05-cloudflare-agent-primitives.md)).
- Version control hosts other than GitHub (for now).
- A shared, operator-paid model key.
- Pooled or pre-warmed shared Devboxes — conflicts with one throwaway Devbox per Session ([Namespace Devbox API capabilities](issues/01-namespace-devbox-api.md)).
