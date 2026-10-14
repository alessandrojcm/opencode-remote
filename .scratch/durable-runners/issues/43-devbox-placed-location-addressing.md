# Addressing a Devbox-placed Session's files from the PWA

Type: research
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

[Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md) put `fs.*`, `vcs.*` reads, `session.diff` and `session.revert.*` on the PWA's allowlist ([Browser-to-Brain API contract](19-browser-to-brain-api-contract.md)). In OpenCode 2.0.25, though, the public routes address a Location by `directory` alone, because `Location.PublicRef` omits `workspaceID`. [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md) found that `file.list`/`file.find` for `/projects/<owner>/<repo>` land on the bare Location (no Devbox) instead of the Session's Workspace-placed one.

From the OpenCode `v2` source, which seam reaches the Session's Devbox?

- Does any public route already resolve a Session's full Location? `server/src/handlers/vcs.ts` reads `location.workspaceID`, and `session.diff`/`revert` are Session-scoped.
- Is there a header or field for a workspace-addressed Location, or open upstream work on one?
- Failing that, what would a Brain product route that resolves the Session's Location in-process cost, compared with an upstream workspace-addressed `Location.Ref` on the public API?

Note that several Sessions of one Project share the directory but not the Devbox.
