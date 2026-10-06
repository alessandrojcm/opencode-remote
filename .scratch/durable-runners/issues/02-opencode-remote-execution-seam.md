# OpenCode V2 remote execution seam

Type: research
Status: open
Blocked by: none
Research: branch `research/opencode-remote-execution-seam`, findings at `.scratch/durable-runners/research/opencode-remote-execution-seam.md` on that branch
Map: [../map.md](../map.md)

## Question

In OpenCode V2 (branch v2), how would a remote Devbox back the services the workerd profile stubs out — FileSystem, FileSystemSearch, Pty, the process spawner (Shell/bash tool), Vcs and Snapshot? Find the service interfaces, what each tool actually calls, whether there is an existing remote/workspace/location adaptor concept (e.g. `packages/core/src/workspace.ts`, Locations), whether replacements can be supplied from `OpenCodeWorkerd.create`/plugins or require forking, and how Projects/Locations/Sessions map to directories so one Brain can address a per-Session Devbox.
