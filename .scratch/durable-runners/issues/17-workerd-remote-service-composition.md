# Workerd remote service composition

Type: research
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

How should the Brain supply a Namespace Workspace driver plus replacement Shell, Pty, FileSystem, FileSystemSearch, Vcs and Snapshot services to OpenCode in workerd? Compare: (a) the Effect workerd SDK (`workspaceProviders`) plus whatever replacement hook exists, (b) internal embedding (`ServerWorkerd`/`ServerFetch.make` with custom `replacements`) and its package-boundary risk, (c) an additive upstream option on `OpenCodeWorkerd.create`, (d) a small fork. For each: exact entry points, which services can be replaced, how plugins and `events.persist` are preserved, and the upgrade burden. Also check whether OpenCode upstream has open work on remote/hosted workspaces in workerd.

## Answer

Neither public workerd facade can replace Shell, Pty, FileSystem, FileSystemSearch, Vcs or Snapshot today. The Effect `OpenCodeWorkerd.create` only accepts `workspaceProviders` (the Namespace Workspace driver), and the Promise facade doesn't even take that. Plugins can't replace core service nodes, because they register after the graph is built. Shell isn't stubbed by the profile, but it writes output to the Brain's filesystem, so it must be replaced too.

**For the spike:** use the internal path. That's `ServerFetch.make(ServerWorkerd.serverOptions(...), { overrides: [...ServerWorkerd.replacements(...), ...custom, WorkspaceDriver registry] })`, or `EmbeddedHost.create` for typed handles. Keep `events.persist: true` and eager boot so eviction recovery still works.

**For the product:** upstream an additive replacement option on the Effect workerd SDK (and the Promise one if we use it). Fall back to a small pinned fork only if that's blocked; the August layer-graph refactor touched 118 files, so a fork would be costly to maintain.

Upstream to track: #45612 (supported WorkspaceDriver registration, open), #42184 (workerd shell permission parser blocker, open), #52978/#52979 (remote Workspace read and ripgrep fixes). Full findings: [research/workerd-remote-service-composition.md](../research/workerd-remote-service-composition.md).

## Comments

- [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md) should use the internal composition route and must check whether upstream #42184 blocks the bash tool on workerd.
