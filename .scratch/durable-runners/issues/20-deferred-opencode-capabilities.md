# Capabilities deferred from the minimal slice

Type: grilling
Status: resolved
Blocked by: 17
Map: [../map.md](../map.md)

## Question

Which OpenCode capabilities does the minimal end-to-end slice deliberately ship without, given the cost of re-implementing them over a Devbox: interactive terminal (Pty), snapshot/revert, VCS status/diff, file-tree navigation endpoints, stdio MCP? For each, accept absence, provide a degraded version, or require it.

## Answer

Decided in a grilling session (2026-10-07). Only the interactive terminal is left out. Everything else is **required** in the slice, backed by the Session's Devbox.

**What the agent loop actually depends on** (from `packages/core/src`): the bash tool and background commands use `Shell` (`tool/plugin/shell.ts`), not Pty. `Snapshot` is captured at the start and end of every step (`session/runner/step.ts`) and feeds the per-step file list, turn diffs (`session/diff.ts`) and revert (`session/revert.ts`); under the workerd no-op all of these go silently empty. `FileSystem`/`FileSystemSearch` serve only the `fs.*` HTTP handlers (the agent's `read` uses `Environment.files`). Vcs serves the `vcs.*` routes and the plugin API. stdio MCP is Location-scoped and spawns through `Environment` (`mcp/stdio.ts`), so with the Workspace driver it runs on the Devbox.

| Capability | Decision |
|---|---|
| **Pty** | **Not included.** `pty.*` and `persistent-pty.*` stay denied, and the Pty stub stays. For a terminal, the User runs `devbox ssh <id>` from their own linked Namespace workspace; the Devbox chip shows a copyable command. SSH doesn't pause the idle timers, because the Brain can't see it. |
| **Shell** | **Required, full contract** in a remote replacement: foreground, background with output cursor, `create/list/get/wait/result/timeout/output/remove`, cancel. The background output file lives **on the Devbox**, so the agent can `read` the path it's given. Background commands die when the Devbox stops. No User `!` shell: `session.shell` stays denied. |
| **Snapshot / revert** | **Required, durable across Devboxes.** A remote Snapshot service runs on the Devbox. OpenCode's stock Snapshot keeps trees in a private, unreferenced git dir (`<data>/snapshot/<project>/<hash>`, `snapshot.ts:91-103`), which a destroy wipes. Instead, each snapshot tree gets a ref (`refs/opencode/snapshots/<id>`) and goes to a **per-Session Cloudflare Artifacts repo**. The repo is created with the Session and deleted with it. Snapshot refs are pushed at every checkpoint and fetched on rebuild. The Devbox gets a **short-lived, repo-scoped Artifacts token**, refreshed by the Brain on each Devbox start. That's allowed: ticket 13 bars only *GitHub* credentials from the Devbox. `session.diff` and `session.revert.stage/clear/commit` are allowed. |
| **Vcs** | **Required.** A remote Vcs service runs `git` on the Devbox: `info`, `branches`, `status`, `diff` (including vs base). |
| **FileSystem / FileSystemSearch** | **Required, every operation**, including `fs.write` (the Devbox is a full system; no artificial limits). `find` uses `rg` on the Devbox. |
| **stdio MCP** | **Required**, through the Workspace driver's spawner. MCP servers connect **lazily** once the Devbox is running and reconnect after a rebuild. A Location starting never wakes a Devbox, and MCP processes don't count as activity. Global stdio MCP config runs one process set per Session's Devbox. |
| **Agent instruction** | None. The agent won't reach for a Pty, and nothing else is missing. |

**When no Devbox is running**
- Reads (`fs.read/list/find`, Vcs `status/diff`, file browsing) come live from a running Devbox. When it's stopped or destroyed, they come **read-only from the last checkpoint** on GitHub (tree/contents and compare API through the gateway's GitHub App key), labelled "as of `<sha>`", with a *Start Devbox* button. Browsing never wakes a Devbox.
- Writes (`fs.write`) and reverts **start** a stopped Devbox, or **rebuild** a destroyed one from the Session branch (fetching snapshot refs from Artifacts), then apply. Both are explicit User actions, so they count as activity. The UI shows the same "starting" state as when sending a message.

**To verify in the walking skeleton:** first snapshot push to an empty Artifacts repo uploads every blob the tree references (about the worktree size; 1 GB per repo and 32 MB per blob limits), so measure it on a real repo and check whether Artifacts `import` can seed the repo from GitHub; whether Namespace reports SSH connections (so SSH could hold the Devbox awake); that edit/write/patch tool diffs still render; that lazy MCP connect is possible without waking a stopped Devbox.

**Knock-on changes:** [PWA feature scope and UI approach](15-pwa-feature-scope.md) brings back Changes, Files, *Revert to here* and `@file` autocomplete. The [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md) allowlist gains `fs.*`, `vcs.*` reads, `session.diff` and `session.revert.*`. [Brain-to-Devbox transport](23-brain-to-devbox-transport.md) must support long-lived bidirectional stdin and file operations. [Session checkpoint protocol](21-session-checkpoint-protocol.md) includes the snapshot-ref push to Artifacts. The [Workerd remote service composition](17-workerd-remote-service-composition.md) replacement list now needs real implementations of all six services.
