# Map: OpenCode Durable Runners

Label: wayfinder:map

## Destination

A buildable spec for a minimal end-to-end slice: a User signs into a Svelte PWA on Cloudflare, picks a Project, and starts a Session; the Brain (OpenCode V2 in a Durable Object) runs the agent loop and executes tools on a throwaway Devbox in Namespace built from the Project's Blueprint; the Session survives the User's device going away; Customizations (skills and plugins written by the User or by the agent itself) persist in the Brain. Built for one User, but with per-User data isolation so others can use it later.

## Notes

- Domain glossary: `CONTEXT.md` (User, Project, Session, Brain, Devbox, Blueprint, Customization). Use those terms.
- Every grilling session uses `/grilling` and `/domain-modeling`; research tickets use `/research` and cite primary sources (OpenCode V2 source is the `opencode` project reference, branch `v2`).
- Hard constraints: the Brain lives in a Durable Object, fully detached from Devboxes. One Devbox per Session, destroyed when idle; it never outlives its usefulness.
- Code persists by committing and pushing to the version control system the Project was cloned from (GitHub for now). The Devbox gets that host's credentials.
- Self-modification is a core goal, not optional: losing it would be a big downgrade from OpenCode V2.
- Model providers: whatever OpenCode supports, bring-your-own credentials per User.
- Prefer a Cloudflare agent primitive (Agents SDK, Artifacts, Workflows, Secrets Store, Access, Worker Loader, …) when it fits; say why when we don't use one.
- Execution override: `prototype` and `task` tickets may produce throwaway spike code on `spike/<name>` branches. Production building happens after the map.
- Known starting fact: `@opencode/sdk/workerd` officially boots OpenCode V2 in a DO on DO SQLite with eviction recovery; FileSystem, FileSystemSearch, Pty and process spawn are stubbed "until a remote sandbox backs them", Vcs/Snapshot are no-ops, plugins are precompiled-only, stdio MCP is unavailable (`packages/server/src/workerd.ts`).
- Tracker: local markdown under `.scratch/durable-runners/` (see "Wayfinding operations" in the local tracker convention).

## Decisions so far

<!-- one line per closed ticket: [title](issues/NN-slug.md) — gist -->

- [Namespace Devbox API capabilities](issues/01-namespace-devbox-api.md) — full lifecycle/exec/file/PTY coverage over a Connect HTTP API; Node SDK not proven on workerd; delete wipes storage; $0.004/Devbox Minute; scoped token, no Cloudflare OIDC yet

## Not yet specified

- **Hosted vs self-hosted distribution**: publish a hosted service, or a repo people deploy to their own Cloudflare + Namespace accounts. Affects auth provider choice, billing, and who owns Namespace credentials.
- **Cross-User / shared data**: whether anything needs a database beyond each DO's SQLite (Turso, D1). Likely only once there is shared or aggregated data.
- **Notifications**: telling a User on their phone when the agent needs a permission answer or finishes (Web Push from the PWA).
- **Cost controls**: per-User budgets for Devbox minutes and model spend; what happens when exceeded.
- **Smarter Devbox lifecycle**: beyond idle timeout + hard deadline (e.g. pre-warming, suspend/resume) once the simple policy exists.
- **Per-Project Customization opt-in**: whether a Project can enable or disable specific Customizations.
- **AI Gateway**: routing model traffic through Cloudflare AI Gateway for logging, caching, or limits.
- **Offline PWA behaviour**: what the app does without a connection.

## Out of scope

- Version control hosts other than GitHub (for now).
- A shared, operator-paid model key.
- Pooled or pre-warmed shared Devboxes — conflicts with one throwaway Devbox per Session ([Namespace Devbox API capabilities](issues/01-namespace-devbox-api.md)).
