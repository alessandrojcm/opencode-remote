---
status: accepted
---

# OpenCode runs embedded on the Brain, with host seams routed to each Sandbox by path

The Brain runs OpenCode V2 inside our own server process instead of `opencode serve`. The server is `@opencode/server`'s `createRoutes` on `Bun.serve`, pinned to one OpenCode release. It replaces a handful of OpenCode's internal layer nodes, so that anything under a Project's path goes to that Project's Sandbox Sprite, and everything else stays on the Brain:

- the process spawner (`CrossSpawnSpawner.node`, under `AppProcess` and `Environment`): a process runs where its working directory is, and git also where `-C`, `--git-dir` or `--work-tree` point;
- `FSUtil.node`: file calls go through one long-lived fs agent per Sandbox over the Brain's ssh master;
- `Environment.node`: tool file operations are routed per path;
- `Pty.node`: a terminal in a Project becomes `ssh -tt` to its Sandbox;
- Project plugins: before each plugin activation, the Project's `.opencode/` (and any configured plugin directory) is mirrored to the same path on the Brain with `rsync --checksum --delete`, because OpenCode's plugin loader reads raw disk and plugins run in the Brain's process;
- the watcher backend (`Watcher.nativeNode`): watches on routed paths run inside the Sandbox's fs agent, so Project plugins, config and `AGENTS.md` hot-reload.

Every Location stays local, and no Session is placed in a Workspace. The Working copy exists only on the Sandbox, with no mount. OpenCode's snapshot store is routed with it, so snapshots, revert, `vcs`, Project identity, worktrees, `AGENTS.md` and `.opencode/` discovery all see the Sandbox, and they see it coherently.

This relaxes "documented interfaces only" in [ADR 0002](0002-opencode-unchanged-on-brain-sprite.md). The rest of ADR 0002 still holds: one Brain Sprite holds every Session and global Customization, and Cloudflare only fronts it. This ADR supersedes [ADR 0003](0003-working-copy-on-mounted-sandbox.md): the Working copy stays on a per-Project Sandbox at the same path, but nothing is mounted. Decided by the User on 2026-10-14, after [Path-routed host seams](../../.scratch/remote-opencode/issues/22-path-routed-host-seams.md). It is a bridge until OpenCode's Workspace driver is feature-complete, and then it is probably superseded again.

## Considered Options

- **Stock `opencode serve` with the Working copy mounted over SSHFS** (ADR 0003): the mount isn't coherent, so snapshots miss shell-made edits ([Mounted Sandbox prototype](../../.scratch/remote-opencode/issues/09-mounted-sandbox-prototype.md)).
- **A Workspace driver** ([Workspace driver spike](../../.scratch/remote-opencode/issues/19-workspace-driver-spike.md)): commands and tool files reach the Sandbox, but git, snapshots, revert, discovery and every directory-addressed route still use the Brain's disk.
- **One OpenCode server per Sandbox** ([Shared Session store](../../.scratch/remote-opencode/issues/20-shared-session-store.md)): Session history and Customizations get split across Sprites.
- **The interim plan:** one server, with every Working copy on the same Sprite. It gives up per-Project isolation and Resets.

## Consequences

- We own a server process. It must do what the CLI does at startup, starting with `ensurePluginRuntime()`: without it, no plugin that imports `effect` or `@opencode/plugin` loads. It needs its own web app delivery (the stock UI ships only inside the CLI binary), password handling, restart continuity (`installRestartContinuity`), and an update path. `opencode service` and `opencode pair` aren't available.
- Every OpenCode upgrade is pinned, and before it's adopted the internals are re-checked. The internals are the node names and the untyped assumptions listed in ticket 22. Any new raw `node:fs`, native module or `bun-pty` call in core leaks to the Brain silently. The Brain therefore never holds a copy of a Working copy, apart from the `.opencode/` mirror, so that a leak fails loudly.
- Project plugins run in the Brain's process, next to the model keys and `opencode.db`. Stock OpenCode does the same, but there the process shares a disk with the Working copy; here it doesn't. The V2 plugin API has no file or process API, so a plugin that does real work on the Project uses `node:fs`, `Bun.spawn` or `Bun.$` directly, and those reach the Brain. **This is an open gap.** Reads of Project files fail with ENOENT, and so do spawns in the Project directory. Spawns without a cwd run on the Brain. Writes either fail or land in the Brain's mirror tree and are lost.
- The snapshot store lives on the Sandbox, so it dies with a Reset, together with per-step revert for older turns.
- With several Sandboxes, the per-Project paths under OpenCode's data dir (`snapshot/<projectID>/`, `worktree/<id>/`) have to be routed per Project.
