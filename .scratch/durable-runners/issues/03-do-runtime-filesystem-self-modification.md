# Runtime-mutable storage for self-modification in a DO

Type: research
Status: open
Blocked by: none
Research: branch `research/do-runtime-filesystem-self-modification`, findings at `.scratch/durable-runners/research/do-runtime-filesystem-self-modification.md` on that branch
Map: [../map.md](../map.md)

## Question

Can a Durable Object have a filesystem-like store that OpenCode can change at runtime, so the agent can write skills and plugins for itself? Investigate: what filesystem (if any) Workers/DOs expose under nodejs_compat (node:fs, /tmp, persistence), Cloudflare Artifacts (what it is, git semantics, API, limits, pricing), R2/DO storage as a backing store, and Dynamic Workers / Worker Loader for loading plugin code at runtime. On the OpenCode side: how V2 self-modification works today (which files it writes for skills, plugins, agents, config), and whether skill/plugin/config discovery can read from a non-disk source in the workerd profile (it is currently precompiled-only).
