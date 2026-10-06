# Runtime-mutable storage for self-modification in a DO

Type: research
Status: resolved
Blocked by: none
Research: branch `research/do-runtime-filesystem-self-modification`, findings at `.scratch/durable-runners/research/do-runtime-filesystem-self-modification.md` on that branch
Map: [../map.md](../map.md)

## Question

Can a Durable Object have a filesystem-like store that OpenCode can change at runtime, so the agent can write skills and plugins for itself? Investigate: what filesystem (if any) Workers/DOs expose under nodejs_compat (node:fs, /tmp, persistence), Cloudflare Artifacts (what it is, git semantics, API, limits, pricing), R2/DO storage as a backing store, and Dynamic Workers / Worker Loader for loading plugin code at runtime. On the OpenCode side: how V2 self-modification works today (which files it writes for skills, plugins, agents, config), and whether skill/plugin/config discovery can read from a non-disk source in the workerd profile (it is currently precompiled-only).

## Answer

Not with stock OpenCode. The workerd profile reads config from an inline string, stubs FileSystem, and has empty plugin discovery. Workers `node:fs` exists but isn't durable (`/tmp` is per-request, `/bundle` is read-only). Durable options: DO SQLite (strongly consistent; 2 MB per value, 10 GB per object) for a per-User Customization manifest and small sources; R2 for larger content-addressed blobs; Cloudflare Artifacts (beta) is Git-compatible repo storage for versioning/audit, not a mounted filesystem. **Skills are feasible**: a bundled bridge plugin can load skill text from SQLite/R2 into OpenCode's transformable/reloadable `Skill` registry. **Plugins are hard**: Dynamic Workers (Worker Loader) can run runtime-supplied JS, but as a separate Worker, so self-written plugins need a bridge/RPC protocol rather than an in-isolate import. OpenCode's normal self-modification is disk-based (`skills/`, `agents/`, `plugins/`, config files). Full findings: [research/do-runtime-filesystem-self-modification.md](../research/do-runtime-filesystem-self-modification.md).

## Comments

- Graduated: [Customization activation contract](18-customization-activation-contract.md).
- Tension for [Customization storage and loading](14-customization-storage-and-loading.md): [Cloudflare agent primitives catalogue](05-cloudflare-agent-primitives.md) argues against Dynamic Workers initially and for a trusted build-and-redeploy pipeline instead; ticket 14 decides.
