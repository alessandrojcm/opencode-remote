# Workspace driver spike

Type: prototype
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/sprites-workspace-driver` (worktree `.worktrees/sprites-workspace-driver`)

## Question

[Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) found that the SSHFS mount isn't coherent. After a Sandbox command changes a file, the Brain sees the old version for about 1–2 s, so snapshots miss shell-made edits. Turning the cache off makes `vcs/status` about 10 s. A Workspace driver would send commands *and* files to the Sandbox with no mount, but current `v2` routes only part of OpenCode through it (see the map's "If the mount fails").

Build the thinnest server that can host a driver, then **list exactly which features work through a Sprites driver today and which still touch the Brain's disk.** It must be good enough for the User to decide between:
- waiting for upstream ([#45612](https://github.com/anomalyco/opencode/issues/45612) for registration; [#44568](https://github.com/anomalyco/opencode/issues/44568) and its siblings for coverage);
- relaxing "documented interfaces only" now;
- the parked one-server-per-Sandbox alternative.

Reuse what [durable-runners 41](../../durable-runners/issues/41-ssh-workspace-driver-skeleton.md) (`spike/ssh-workspace-driver`) learned. It ran `shell`, `read`/`write`/`edit`, `glob`, `grep` and stdio MCP through a driver in workerd. It didn't test git, snapshots or config discovery.

1. **Thin server on the Brain**, on its own port and its own database, beside the stock `opencode serve`:
   - Host the API on the internal composition route with a driver registered: `@opencode/server/routes` `createRoutes`, or the Effect SDK's `OpenCode.create(options, { overrides })`.
   - Serve HTTP and SSE with `Bun.serve`.
   - Record what this costs compared with `opencode serve`: the internal packages pinned, password, restart continuity, web UI, Pty WebSocket, and how a Session gets a `workspaceID` now that the protocol's Workspace API is gone (`487e1bd7`).
2. **Sprites driver:** spawner and file overrides that reach `sbx-hono-2`, over the Brain's existing SSH master or the Sprites exec and `/fs` API, whichever is quicker to get working. The Working copy exists only on the Sandbox. No mount.
3. **Feature matrix** for a Session placed in the Workspace. For each item, say whether it works, where it runs (Sandbox or Brain), and how fast:
   - `shell`; `read`, `write` and `edit`; `glob` and `grep`;
   - a per-step snapshot of a **shell-made** edit, and revert;
   - `vcs/status` and `vcs/diff`; Project identity;
   - `AGENTS.md`, plus `.opencode/` agents and plugins discovered from the Sandbox;
   - worktrees; Pty; the public `fs.*` routes;
   - the coherence case from ticket 09: a shell edit read back at once.
4. **Verdict:** what has to land upstream before this replaces the mount, and whether anything here is worth reporting on #45612 or #44568.

## Comments
- Session 1 (2026-10-14): **all four steps done.** Commit `92b9096` on `spike/sprites-workspace-driver` (`sprite/driver/`). OpenCode 2.0.29 (the first release after `c50e39b7`, which routes file operations through `Workspace.connect`). Brain `opencode`, Sandbox `sbx-hono-2`, `honojs/hono` at `552ea024`. The Brain's `/projects/honojs/hono` was removed, so any host-disk access shows up as a failure.
  - **Step 1, the thin server, works:** `server.ts`, about 100 lines.
    - It does what `EmbeddedHost` does, but on `@opencode/server/routes` `createRoutes(options, urls, [WorkspaceDriver.node.replace(WorkspaceDriver.registryNode({ sprites }))])`, served with `Bun.serve` through `HttpEffect.toWebHandlerWith`. It started first time: the database bootstrapped in 34 ms, with its own XDG dirs (`run.sh`).
    - Password auth comes for free with `createRoutes`. SSE and the JSON API work.
    - What it costs compared with `opencode serve`:
      - direct dependencies on `@opencode/core`, `@opencode/server` and `effect`, pinned to the exact release;
      - no stock web app (it ships only in the CLI binary);
      - no `installRestartContinuity` (only `resumeSuspendedSessions` runs);
      - no `opencode service` or `opencode pair`.
    - **A Session can't be placed in a Workspace over HTTP:** `Location.PublicRef` omits `workspaceID`, and the protocol's Workspace API is gone. The server adds `POST /spike/session`, which calls `Workspace.Service.create/provision` and `Session.Service.create({ location: { directory, workspaceID } })`. Every later Session route (prompt, shell, messages, revert) works by `sessionID`.
  - **Step 2, the Sprites driver, works:**
    - `driver.ts`: binding `{ sandbox }`, no file overrides.
    - `spawner.ts`: wraps Node's `ChildProcessSpawner`, so each process becomes `ssh <sandbox> '<pid file; PATH; cd; exec env … argv>'` over the Brain's `ControlMaster`. Kill is `pkill -s` on the remote ssh session.
    - `Workspace.connect` runs OpenCode's exec-default file scripts (`stat`, `cat`, `find`) through that spawner, so files go to the Sandbox with no mount and no `/fs` API.
    - The first connect took about 2.4 s; later spawns took 30–40 ms (file scripts) and 200–500 ms (`rg`).
  - **Step 3, the feature matrix** (Session placed in the Workspace):

    | Feature | Result | Where it runs |
    |---|---|---|
    | Session shell (`!`) | ✅ `sbx-hono-2`, the Sandbox's `node`, git HEAD | Sandbox |
    | `shell` tool | ✅ 206 ms | Sandbox |
    | `read` / `write` / `edit` | ✅ `read` 56 ms | Sandbox (exec-default scripts) |
    | `glob` / `grep` | ✅ 495 then 74 ms / 511 ms (89 matches); `rg` runs on the Sandbox | Sandbox |
    | **Coherence** (ticket 09's failing case: `sed -i` then an immediate `read`) | ✅ the read sees the change | Sandbox |
    | A typical turn (glob, grep, shell edit, read, reply) | ✅ 12.2 s | — |
    | **Per-step snapshots** | ❌ none recorded; no `snapshot/` store created | needs git on the host |
    | **Revert** | ❌ `stage` returns `files: []` and the shell edit stays | — |
    | **Project identity** | ❌ `eb35ab58…` (fallback), not the remote-derived `8bbf308d…` | git on the host |
    | `AGENTS.md` | ❌ not in context; the model answered "Unknown" | host disk |
    | `.opencode/` agents and plugins | ❌ the Project plugin never loaded | host disk |
    | `/api/location`, `vcs`, `vcs/status`, `vcs/diff` | ❌ 404 `LocationNotFoundError` | directory-addressed, host |
    | Pty (`POST /api/pty`) | ❌ 404 | directory-addressed, host |
    | `fs.*` routes | ❌ 404 | directory-addressed, host |
    | Worktrees | ❌ "Worktree directory unavailable" | git on the host |

  - **Step 4, verdict.** The driver fixes coherence by construction, and everything an agent *does* (shell, files, search) works on the Sandbox. Everything OpenCode *knows* about the Working copy (Project identity, git, snapshots, revert, diffs, `AGENTS.md` and Project config) still comes from the Brain's disk, and so do all directory-addressed routes. **Losing snapshots and revert is worse than ticket 09's mount**, which loses them only for shell-made edits. Before this can replace the mount, upstream has to:
    1. Route core git (`packages/core/src/git.ts`, the global `AppProcess`) through the Location's environment. That covers snapshots, `vcs/*`, Project identity and worktrees. The snapshot store would also have to live where git runs, or snapshot through the environment.
    2. Route FileSystem resolve/read/list ([#44568](https://github.com/anomalyco/opencode/issues/44568)) and instruction and config discovery through the environment, so `AGENTS.md` and `.opencode/` load.
    3. Let directory-addressed routes reach a Workspace Location (`Location.PublicRef` has no `workspaceID`; ticket 41 found the same for `fs.*`).
    4. Register drivers from a plugin or config ([#45612](https://github.com/anomalyco/opencode/issues/45612)), so `opencode serve` can be kept.
  - **Worth reporting upstream:** the matrix above, as a comment on #45612 with links to #44568. It shows what a Sprites driver gets today on 2.0.29, and that git, snapshots and discovery are the blockers. I haven't posted it; it would go out under the User's account.
  - **Cleanup:** the spike server is stopped, the Brain's SSH master to `sbx-hono-2` is closed, and the probe files on `sbx-hono-2` are excluded from git. `~/spike-driver` and `~/spike-xdg` remain on the Brain.

## Answer

Resolved 2026-10-15. **A Sprites Workspace driver can't replace the mount on OpenCode 2.0.29.** A thin `createRoutes` server can host the driver, and everything the agent *does* runs coherently on the Sandbox: shell, files and search. But everything OpenCode *knows* about the Working copy still comes from the Brain's disk. That covers Project identity, git, snapshots, revert, `vcs/*`, `AGENTS.md`, `.opencode/` discovery, worktrees, and every directory-addressed route (`location`, `vcs`, `fs.*`, Pty). So snapshots and revert are lost entirely. Before a driver can do the job, upstream has to route core git and discovery through the environment, let directory-addressed routes reach a Workspace Location, and let a plugin or config register a driver ([#45612](https://github.com/anomalyco/opencode/issues/45612)). The map tracks upstream status under "If the mount fails".

The User chose not to wait for upstream. The bridge became [Path-routed host seams](22-path-routed-host-seams.md), which is [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md). It reused this spike's thin server and ssh spawner. The feature matrix hasn't been posted to #45612. It would go out under the User's account. Leftovers on the Brain: `~/spike-driver` and `~/spike-xdg`.
