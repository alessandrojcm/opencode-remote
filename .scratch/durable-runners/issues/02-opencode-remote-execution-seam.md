# OpenCode V2 remote execution seam

Type: research
Status: resolved
Blocked by: none
Research: branch `research/opencode-remote-execution-seam`, findings at `.scratch/durable-runners/research/opencode-remote-execution-seam.md` on that branch
Map: [../map.md](../map.md)

## Question

In OpenCode V2 (branch v2), how would a remote Devbox back the services the workerd profile stubs out — FileSystem, FileSystemSearch, Pty, the process spawner (Shell/bash tool), Vcs and Snapshot? Find the service interfaces, what each tool actually calls, whether there is an existing remote/workspace/location adaptor concept (e.g. `packages/core/src/workspace.ts`, Locations), whether replacements can be supplied from `OpenCodeWorkerd.create`/plugins or require forking, and how Projects/Locations/Sessions map to directories so one Brain can address a per-Session Devbox.

## Answer

OpenCode V2 already has a remote seam: a `Location` with a `workspaceID` gets its `Environment` (process spawner + file ops) from a provider-owned **Workspace driver** (`create/connect/suspendForIdle/destroy`, opaque persisted binding). A Namespace Workspace driver per Session covers read/glob/grep/write/edit/patch and command spawning. Not covered: `Shell` writes output via Node `fs` in the Brain (needs a replacement), `Pty` is local-native (needs a remote replacement), `FileSystem`/`FileSystemSearch` HTTP endpoints are separately stubbed, and `Vcs`/`Snapshot` are no-ops. Workspace providers are only exposed via the **Effect** workerd SDK (`workspaceProviders`); the Promise `OpenCodeWorkerd.create` has no replacements option, so the remaining services need an upstream option, internal embedding, or a small fork. Full findings: [research/opencode-remote-execution-seam.md](../research/opencode-remote-execution-seam.md).

## Comments

- Graduated: [Workerd remote service composition](17-workerd-remote-service-composition.md), [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md).
