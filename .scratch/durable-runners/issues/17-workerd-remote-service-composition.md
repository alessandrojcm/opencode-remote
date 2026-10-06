# Workerd remote service composition

Type: research
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

How should the Brain supply a Namespace Workspace driver plus replacement Shell, Pty, FileSystem, FileSystemSearch, Vcs and Snapshot services to OpenCode in workerd? Compare: (a) the Effect workerd SDK (`workspaceProviders`) plus whatever replacement hook exists, (b) internal embedding (`ServerWorkerd`/`ServerFetch.make` with custom `replacements`) and its package-boundary risk, (c) an additive upstream option on `OpenCodeWorkerd.create`, (d) a small fork. For each: exact entry points, which services can be replaced, how plugins and `events.persist` are preserved, and the upgrade burden. Also check whether OpenCode upstream has open work on remote/hosted workspaces in workerd.
