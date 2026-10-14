# Path-routed host seams on an embedded server

Type: prototype
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/path-routed-seams` (worktree `.worktrees/path-routed-seams`, code in `sprite/seams/`)

## Question

The interim plan in the map is one OpenCode server on one Sprite, until the Workspace driver is feature-complete. The User asked (2026-10-14) why we can't embed OpenCode ourselves and fill the gaps on our side, since V2 is built from replaceable layers. This spike tests the cheapest version of that.

[Workspace driver spike](19-workspace-driver-spike.md) sent everything through *Workspace placement*, and upstream's coverage stops there. Git, snapshots, revert, Project identity, worktrees, `AGENTS.md` and `.opencode/` discovery, and the directory-addressed routes all still use the Brain's disk. Three of those gaps have no upstream issue (see the table in the map's "If the mount fails").

This spike keeps every Location *local*, with no `workspaceID`, and replaces the host seams underneath with versions that **route by path**. Anything under `/projects/<owner>/<repo>` goes to that Project's Sandbox, and everything else stays on the Brain. If that works, the directory-addressed routes work too, because no Session is placed in a Workspace. It amounts to a mount inside OpenCode, and it is coherent because nothing is cached.

**Does routing `AppProcess`, `FSUtil` and the local Environment by path make the Brain behave as if the Working copy were local, with acceptable latency?**

This would relax "documented interfaces only" ([ADR 0002](../../docs/adr/0002-opencode-unchanged-on-brain-sprite.md)): it needs an embedded host with `LayerNode` overrides, and plugins can't replace core services. Treat it as an experiment. Accepting it is the User's call.

## The seams

OpenCode V2 source at the `opencode` project reference. Upstream's `v2` branch has been frozen at `46172108` since 2026-10-10, so check current code on `dev` (`gh api "repos/anomalyco/opencode/contents/<path>?ref=dev"`). The spike pins 2.0.29, as ticket 19 did.

- **`CrossSpawnSpawner.node`** (`packages/util/src/cross-spawn-spawner.ts`): the base `ChildProcessSpawner` under both `AppProcess` (`packages/util/src/process.ts`, the global node used by 13 core files including all of `packages/core/src/git.ts`) and `Environment` (`packages/core/src/environment/environment.ts`). Route a process to the Sandbox when its `cwd`, or a `--work-tree`/`--git-dir`/`-C` argument for git, is under `/projects/`. Ticket 19's `sprite/driver/spawner.ts` (`makeSandboxSpawner`: `ssh <sandbox> '<pid file; PATH; cd; exec env … argv>'` over the Brain's ControlMaster, killed with `pkill -s`) is the remote half. Override `AppProcess.node` instead if replacing the base spawner proves too broad.
- **`FSUtil.node`** (`packages/util/src/fs-util.ts`, global, used by 49 core files): snapshots, `project.ts`, worktrees, `config/discovery.ts` and the `config/plugin/*` loaders for instructions, skills, agents and commands all go through it. Route operations on paths under `/projects/` to the Sandbox. The quickest route is exec scripts through the same SSH master (`stat`, `cat`, `find`, as in OpenCode's `environment/exec-defaults.ts`). The Sprites `/fs` API is an alternative.
- **`Environment.node`** (a Location node): for a local Location it builds `makeLocalDriver(spawner)` (`environment/local.ts`), which deliberately uses raw `node:fs` for tool file operations (read, write, edit, glob). Replace it so that Locations under `/projects/` get a driver built on the remote spawner, with no file overrides, so `makeFiles` falls back to the exec-default scripts as in ticket 19.
- **Expected to stay on the Brain** (record what happens):
  - `plugin/module.ts` `stat`s and `import()`s `.opencode/plugins` from the host disk. Try copying the folder to the same path on the Brain, or accept that Project plugins don't load.
  - `filesystem/watcher.ts` is native and gets no events from the Sandbox. Turn it off (`options.fs.filewatcher: false`).
  - Pty uses `bun-pty`, a local spawn. Leave it unless it's quick to route.
  - **The snapshot store** is a git dir under the Brain's `$XDG_DATA_HOME/opencode/snapshot/<project>/<hash>`, with the Working copy as `--work-tree`. If git runs on the Sandbox, the store must exist at the same path on the Sandbox, so route that path prefix with `/projects/` (the store then lives on the Sandbox and dies with it, which is no worse than ticket 20 found). Watch for code that creates or checks the store with `FSUtil` on one side and runs git on the other.

The overrides go in `createRoutes(options, urls, [ … ])` exactly like ticket 19's `WorkspaceDriver.node.replace(...)` and ticket 20's `Database.node.replace(...)`; global and Location nodes both take `.replace(...)`.

## Setup to reuse

- **Brain:** Sprite `opencode` (`https://opencode-xmsi.sprites.app`). Ticket 19's thin server is in `~/spike-driver`, started with `sprite exec -s opencode -- bash /home/sprite/spike-driver/run.sh`. It has isolated XDG dirs in `~/spike-xdg`, listens on port 8090, and keeps its password in `~/spike-xdg/password`. Copy it rather than editing it in place. Use a new port, such as 8092, and new XDG dirs, so ticket 19's results stay reproducible. The stock `opencode serve --service` (2.0.26, port 8080) has to keep running untouched.
- **Sandbox:** `sbx-hono-2`, with `honojs/hono` at `/projects/honojs/hono`, clean at `552ea024`. It runs only `sshd` (127.0.0.1:2222). Ticket 19 deleted the Brain's copy of `/projects/honojs/hono`, so any access to the host disk fails visibly. Keep it that way. The SSH alias and ProxyCommand come from ticket 09's `sprite/brain/setup-brain.sh` (on `spike/sandbox-hybrid`). Close the SSH master when you're done (`ssh -O exit sbx-hono-2; pkill -f "sprite proxy -s sbx-hono-2"`).
- **Client:** ticket 20's `sprite/shared-store/oc.py` on `spike/shared-session-store` works against any server: `OC=<url> OC_PASSWORD_FILE=<file> oc.py session|list|prompt|json|post`. Prompts wait on `/api/experimental/session/:id/wait`. The prompt route has no `model` field, so `oc.py` sets the model with `POST /api/session/:id/model`. Use `OC_MODEL=opencode/mimo-v2.6-flash-free`, because `cat-jam-free` is deprecated and `ling-3.1-flash-free` is slow.
- **Gotchas:** `docs/agents/sprite-poc-spike.md` covers `sprite exec --file` uploads, `pkill -f` killing its own `bash -c`, the 1–2 s SSHFS staleness, and installing V2 from `opencode.ai/v2/install`. For long-running servers, use a herdr pane if `HERDR_ENV=1`.

## Steps

1. **Server:** copy ticket 19's `server.ts` and replace its driver override with the three path-routed overrides. Create Sessions with the plain `POST /api/session` at `/projects/honojs/hono`. There's no `/spike/session` and no `workspaceID`.
2. **Feature matrix:** re-run ticket 19's table (its step 3) with the same rows. For each row, record whether it works, where it runs, and how long it takes:
   - Session shell (`!`) and the `shell` tool;
   - `read`, `write` and `edit`; `glob` and `grep`;
   - the coherence case: a `sed -i` followed at once by a `read`;
   - a per-step snapshot of a **shell-made** edit, then revert;
   - Project identity (expect the remote-derived `8bbf308d…`);
   - `AGENTS.md` in context;
   - `.opencode/` agents and plugins;
   - `/api/location`, `vcs/status` and `vcs/diff`;
   - worktrees; Pty; the `fs.*` routes.
3. **Latency:**
   - A typical turn: glob, grep, a shell edit, a read and a reply. Ticket 19 measured 12.2 s through the driver.
   - **Session start and the first turn**, because discovery walks up directories and canonicalizes each path with `realPath`, and every call becomes a round trip.
   - Count remote calls per turn, split by seam (process, `FSUtil`, Environment). Ticket 20's `server.ts` shows the counter pattern.
4. **Verdict:**
   - Is this a viable bridge until upstream lands the driver work, or a dead end?
   - Which seams leaked to the host anyway?
   - What would break on an OpenCode upgrade? List the internal imports and node names relied on.
   - Could the same overrides keep the stock web app, or does this always need our own server?

## Done when

- The matrix is filled in, with the latency numbers.
- The spike is committed on `spike/path-routed-seams`, and a comment here points to the commit.
- The Brain's thin server is stopped, the SSH master is closed, and `sbx-hono-2` is back to clean at `552ea024`, or any change to it is noted.

## Answer

**Yes, it's a viable bridge, and the User adopted it as [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md) (2026-10-14).** Every Location stays local on our own embedded OpenCode 2.0.29 server. Routing a handful of internal nodes by path makes the Brain behave as if the Working copy were local, and coherently, because nothing is cached. The routed nodes are the process spawner, `FSUtil`, `Environment`, `Pty`, the watcher backend, and a `ConfigPluginSource` decoration that mirrors `.opencode/`.

Every row that failed through ticket 19's driver now works: shell, files, search, coherence, per-step snapshots of shell-made edits, revert, Project identity, `AGENTS.md`, `.opencode/` agents and plugins (load and hot reload), `vcs/*`, worktrees under the Project, Pty, and `fs.*`.

**Cost:** at most about 1.8 s of remote work per turn, most of it per-step snapshot git spawns. Tools take 60–220 ms, faster than through the driver.

**Seams that still leak to the Brain:**
- Project plugin *code* runs in the Brain's process. The V2 plugin API has no file or process API, so a plugin doing direct I/O on the Project reaches the Brain. The User chose to make Sandbox I/O an explicit API for plugins: [Explicit Sandbox API for Project plugins](23-explicit-sandbox-api-for-plugins.md).
- Worktrees in OpenCode's default directory, which isn't routed.
- The `vcs` untracked-file batch, which falls back correctly.

**Fragility:** upgrades pin to a release. The internal node names and untyped assumptions are listed in the comments, and each upgrade needs a check for new direct disk access. The stock web app doesn't come with an embedded server.

## Comments
- Session 1 (2026-10-14): **all four steps done.** Commits `fe00c80` and `63c1500` on `spike/path-routed-seams` (`sprite/seams/`, see its README). OpenCode 2.0.29, Brain `opencode` (server on 8092, XDG dirs in `~/spike-seams-xdg`), Sandbox `sbx-hono-2`, `honojs/hono` at `552ea024`. The Brain still has no copy of `/projects/honojs/hono`, so any host-disk access fails visibly.
  - **The server:** `server.ts` calls `createRoutes(options, urls, [...])` with four replacements, and Sessions are plain `POST /api/session` with no `workspaceID`:
    - `CrossSpawnSpawner.node`: a routed spawner. A process goes to the Sandbox when its cwd is routed, or for git when `-C`, `--git-dir`, `--work-tree` or `GIT_DIR` is routed. The remote half is ticket 19's `ssh <sandbox> '…'` spawner.
    - `FSUtil.node`: the stock `FSUtil.layer` on top of a routed effect `FileSystem`, plus routed `readDirectoryEntries`, `scan` and `globUp` (the three methods that bypass the injected FileSystem). The Sandbox side is **one long-lived node fs agent per Sandbox** over the ssh master (`fs-agent.ts`, newline-delimited JSON, plain `node:fs` and the same `glob@13.0.5`). I used the agent instead of exec scripts because a call costs 2–6 ms against about 25 ms for an ssh exec.
    - `Environment.node`: tool file operations are routed **per path**, not per Location. Sandbox paths use OpenCode's `execDefaults` through the Sandbox spawner; Brain paths keep `makeLocalDriver`.
    - `Pty.node` (decorated with `mapLayer`; see Pty below).
    - Routed prefixes: `/projects/honojs/hono` and `$XDG_DATA_HOME/opencode/snapshot`, both to `sbx-hono-2`.
    - Options: `fs: { filewatcher: false, fff: false }`. `fff` is a second native indexer of the Brain's disk that the ticket didn't list; `fs.find` falls back to `rg`.
    - Counters by seam: `/spike/stats` and `/spike/recent`.
  - **Feature matrix.** All rows run on the Sandbox unless noted.

    | Feature | Result | Time |
    |---|---|---|
    | Session shell (`!`) | ✅ `sbx-hono-2`, the Sandbox's node v24.18, git HEAD `552ea024` | 1.2 s for the first spawn (the Location was cold) |
    | `shell` tool | ✅ | 93–219 ms |
    | `read` / `write` / `edit` | ✅ exec-default scripts on the Sandbox | 61–84 / 177 / 171 ms |
    | `glob` / `grep` | ✅ `rg` runs on the Sandbox | 75–97 / 87–89 ms |
    | Coherence (`sed -i` then an immediate `read`) | ✅ the read sees the edit, in all 5 runs | — |
    | Per-step snapshot of a **shell-made** edit | ✅ `files=['src/helper/cookie/index.ts']`. The store is on the Sandbox at `~/spike-seams-xdg/data/opencode/snapshot/8bbf308d…/b4cbe24d…`; the Brain has no `snapshot/` dir. Tool-made writes and edits are captured too | about 6 git processes (≈200 ms) per step |
    | Revert | ✅ stage restores the shell edit and deletes a file the turn created; commit works | stage 340–530 ms, commit 20–56 ms |
    | Project identity | ✅ `8bbf308db2b4…` | — |
    | `AGENTS.md` in context | ✅ the model answered "marmalade" | that turn took 4.3 s |
    | `.opencode/` agents | ✅ `probe` is listed in `/api/agent` | — |
    | `.opencode/` plugins | ❌ "failed to load plugin". `plugin/module.ts` `stat`s and `import()`s from the **Brain**. ✅ with a copy at the same path on the Brain (`[project-probe] loaded /projects/honojs/hono`). The copy was removed afterwards | — |
    | `/api/location`, `vcs`, `vcs/status`, `vcs/diff?mode=working`, `vcs/branch` | ✅ | 21 / 26 / 91 / 110 / 56 ms |
    | Worktrees | ✅ with `directory: /projects/honojs/hono/.worktrees`: create, a Session shell inside it, `vcs/status`, remove. ❌ with the default directory (`$XDG_DATA_HOME/opencode/worktree/8bbf30/…`, which isn't routed): git created it on the Sandbox, FSUtil looked on the Brain, and the call failed with "Created worktree could not be opened". I removed that stray worktree by hand | create 290 ms, remove 234 ms |
    | Pty | ❌ stock: bun-pty runs on the Brain, and the missing cwd silently falls back to `/home/sprite`. ✅ with `pty.ts`: the terminal becomes `ssh -tt sbx-hono-2 'cd …; exec "$SHELL" -l'` and ran in `/projects/honojs/hono` with `TERM=xterm-256color`. The WebSocket attach wasn't exercised | — |
    | `fs.*` routes | ✅ `list`, `find`, `read`, `experimental/fs/write` | 23 / 69 / 32 ms |

  - **Latency.** The model (`mimo-v2.6-flash-free`) dominates wall time. Ticket 19's 12.2 s turn used `cat-jam-free`, so the wall times aren't comparable. Compare the tool times and the remote totals instead.
    - **Boot:** 0.4–0.65 s.
    - **First Session create:** 1.85–2.03 s. 1.52 s of it is the fs agent's first call: a new ssh session, the upload check and node start. It made 2 process calls and 4 FSUtil calls.
    - **First turn on a cold Location:** 23.7 s and 32.4 s wall. Remote calls: 46 process (1.76–1.92 s summed), 132–143 FSUtil (1.06–1.08 s), 4 Environment (0.15–0.17 s). This includes creating the snapshot store (`git init`, 279 ms) and config and instruction discovery. Location bootstrap on its own (the first `!`) is 47 FSUtil calls (209 ms) and about 6 git calls. The discovery walk is cheap at 2–6 ms per round trip.
    - **Typical warm turn** (glob, grep, a shell edit, a read and a reply): 39.7, 36.0 and 33.0 s wall. Remote calls: 37–39 process (1.19–1.37 s), 68–72 FSUtil (0.18–0.21 s), 4 Environment (0.14–0.15 s). That's **at most about 1.8 s of remote time per turn** (an upper bound, because some calls overlap). Most of it is per-step snapshots: about 36 git spawns at about 35 ms each.
    - **Tools against ticket 19:** glob 75–97 ms (was 495), grep 87–89 (was 511), shell 93–219 (was 206), read 61–84 (was 56).
  - **Leaks: what touched the Brain anyway.** The cross-side counter stayed at 0 for every run.
    1. `plugin/module.ts`: Project plugins load from the Brain's disk. They need a mirror at the same path, and with it come staleness and sync.
    2. The default worktree directory under `Global.data/worktree`. It needs one more route, or an explicit `directory`.
    3. Pty (bun-pty). It needs the fourth override.
    4. `plugin/vcs/git.ts` `untrackedBatch`: raw `fs.lstat` against the Brain, and a temporary list and index in the Brain's `os.tmpdir()`. Today the files "don't exist" on the Brain, so the batch is skipped and status falls back to a per-file `git diff` on the Sandbox. The results are correct, at one extra process per untracked file. If the Brain ever had a stale copy, `GIT_INDEX_FILE` would point at a Brain file while git runs on the Sandbox.
    5. `filesystem/watcher.ts` and `fff`: both are native, and both are off. Nothing watches Sandbox edits, so config and plugin hot reload don't fire.
    6. `shell/select.ts` `statSync`s the shell, and RipgrepBinary resolves `rg`, on the Brain. Both binaries must exist at the same path on the Sandbox (`/usr/bin/bash`, `/usr/bin/rg`).
  - **What would break on an upgrade.** It relies on these internals:
    - `@opencode/server/routes` `createRoutes(options, urls, replacements)`. `@opencode/server/fetch` `ServerFetch.make(options, { overrides })` is an alternative embedder entry that also adds CORS.
    - The node names `CrossSpawnSpawner.node`; `FSUtil.node`, `FSUtil.layer` and `FSUtil.FileSystemError`; `Environment.node` and `Service` with `execDefaults`, `makeFiles`, `makeLocalDriver` and `Failed` (`@opencode/core/environment/index`); `Pty.node.mapLayer` and `Pty.Service`; and `Location.Service`.
    - The helpers `LayerNode.compile`, `makeLocationNode`, `sameDirectory`, `Global.Path.data` and `SessionRestart.Service`.
    - Behaviour that isn't typed:
      - `FSUtil.layer` bypasses its FileSystem only in those three methods;
      - git spawns with the worktree as cwd or with `--git-dir`;
      - the store is at `Global.data/snapshot/<project>/<hash>`, and worktrees default to `Global.data/worktree/<6>`;
      - the exec-default scripts need GNU coreutils;
      - `glob` must stay at the same version as FSUtil's.
    - **Any new raw `node:fs` or native service in core leaks silently**, as `plugin/module.ts` and `plugin/vcs/git.ts` do today. Each release needs a re-audit. Keeping the Brain without a copy of the Working copy is the canary, because a leak then fails loudly.
  - **Stock web app:** not with this server. The web UI is embedded in the CLI binary (`packages/cli/src/app-assets.ts`, `virtual:opencode-app-assets`) and served by the CLI's `web-ui.ts` around the API. `@opencode/server` doesn't include it, and stock `serve` calls `createRoutes` without overrides, which plugins can't change. Untested options:
    - build `packages/app` at the same tag and serve its `dist` from our `Bun.serve` (it's a same-origin SPA);
    - have the Control plane proxy `/api/*` and `/auth/*` to this server, and everything else to a stock `opencode serve` of the same version, used for assets only.
    Either way, this always needs our own server process.
  - **Verdict: a viable bridge, not a dead end.** Every row that failed through ticket 19's driver now works, except three: Project plugins (they need a mirror on the Brain), default-directory worktrees (they need a route or config), and stock Pty (it needs the fourth override). Latency is fine: at most about 1.8 s of remote work per turn, and tools are faster than through the driver. The costs:
    - It relaxes ADR 0002: an embedded server pinned to internals, with no stock web app, no `opencode service`/`pair` and no `installRestartContinuity`.
    - About 600 lines of spike code over four internal seams.
    - A leak audit on every upgrade.
    - With several Sandboxes, the snapshot and worktree prefixes are per Project (`snapshot/<projectID>/`) and have to be routed once the identity is known. The spike routes the whole `snapshot/` dir to its one Sandbox.
    Accepting it is the User's call.
  - **Known gaps in the spike:**
    - A `PipedCommand` whose cwd is routed dies on the Sandbox spawner, as in ticket 19. The router sends it there, but the spawner refuses it. It never happened in these runs.
    - The Pty decoration ignores OpenCode's configured shell selection. It runs `$SHELL -l` on the Sandbox.
    - Ticket 19's spawner leaves a `/tmp/oc-spawn/<id>` pid file for every process (there were 425 on `sbx-hono-2`).
    - `63c1500` (a cross-side recursive `copy` now fails instead of being emulated) wasn't redeployed to the Brain. That path never ran.
  - **Cleanup:**
    - The spike server is stopped, the Brain's SSH master to `sbx-hono-2` is closed, and the herdr pane is closed.
    - `sbx-hono-2` is clean at `552ea024`. The `.worktrees/reset-wt` worktree and the `wip/*` branches were there before and are unchanged. I removed `~/spike-seams-xdg` (the snapshot store), `/tmp/oc-fs-agent-*.js` and `/tmp/oc-spawn` (including ticket 19's pid files).
    - On the Brain, `~/spike-seams` and `~/spike-seams-xdg` remain, and `/projects/honojs/hono` is still absent. The stock serve on 8080 was untouched.
- Session 1, continued (2026-10-14): **the User accepted the bridge** ([ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md) relaxes ADR 0002's "documented interfaces only" and supersedes ADR 0003), **on the condition that Project plugins work. They now do.** Commits `f8e8b80` and `aedb12c` on `spike/path-routed-seams`.
  - **Why the first run failed was mostly our server, not the seams.** The CLI calls `ensurePluginRuntime()` at startup (`packages/cli/src/index.ts`); `createRoutes` doesn't. Without it, any plugin that imports the host's `effect` or `@opencode/plugin` fails with a bare "Plugin failed to load". The ticket's old `project-probe` imports nothing, which is why it loaded once a Brain copy existed. `server.ts` now calls it.
  - **Loading: a mirror of `.opencode/` at the same path on the Brain.** A second loader search path wouldn't help. The loader reads real local files: `Bun.resolveSync`, `Bun.Transpiler.scan` and `readFileSync` in `@opencode/plugin`'s `source.bun.ts` and `host.ts`, plus `stat` and `import()` in `core/plugin/module.ts`. So `plugins.ts` decorates `ConfigPluginSource.node`. Before every `operations()` call (that is, every plugin activation and reload), it runs `rsync -a --checksum --delete` from the Sandbox over the ssh master (`plugin-mirror.ts`):
    - what it mirrors: the routed config dirs (`.opencode/` with its `node_modules`, plus `.claude/` and `.agents/`), and any routed configured plugin directory;
    - what it refuses: a routed prefix itself, so a whole Working copy is never copied;
    - why `--checksum`: without it, an edit within the same second that keeps the file size passes rsync's quick check;
    - cost: 58–124 ms per activation, nothing in a normal turn.
    Discovery still reads the Sandbox through the routed `FSUtil`. Only the loader sees the mirror.
  - **Reload: a watcher seam.** `watcher.ts` replaces `Watcher.nativeNode`. A watch on a routed path is a `fs.watch` inside the fs agent, which streams events back; watches are re-registered if the agent restarts. Other watches keep the stock backend. `options.fs.filewatcher` is back on (`fff` stays off).
  - **Results on the Brain** (`sbx-hono-2`; the new fixtures `.opencode/plugins/seams-probe.ts`, `.opencode/lib/word.ts` and `.opencode/node_modules/seams-dep` are on the Sandbox only):

    | Check | Result |
    |---|---|
    | A Project plugin with a relative import, a package from `.opencode/node_modules`, and a tool | ✅ `seams-probe` active; the model called `seams_probe_word` and got `quince-jam` (15 ms) |
    | `project-probe` (no imports) | ✅ active |
    | Hot reload: edit `.opencode/lib/word.ts` on the Sandbox only | ✅ the plugin reloaded **about 300 ms** after the write, including the ssh write; the next call returned `medlar-jam` |
    | A new plugin file on the Sandbox, then deleting it | ✅ `late-probe` loaded within 3 s, and disappeared from `/api/plugin` within 3 s |
    | `AGENTS.md` hot reload (a side effect of the watcher seam) | ✅ the probe word changed to "gooseberry" with no Location reload |
    | `vcs/status` and `vcs/diff` with untracked plugin files (`.opencode/` removed from `info/exclude` for the test) | ✅ correct, including `seams-probe.ts` at 23 lines; no stray `/tmp/opencode-untracked-*` on either side |
    | Regression: a typical turn, snapshot and revert | ✅ unchanged: 39 process, 72 FSUtil and 4 Environment calls; no mirror calls during the turn |

  - **What remains:**
    - **Correction (same session): this is an open gap, not a footnote.** Plugins run in the Brain's process. In stock OpenCode that process shares a disk with the Working copy; here it doesn't. The V2 plugin `Context` has no file or process API: `ctx.shell` only hooks shell creation, and a tool's `execute` context carries only IDs and `progress`. So any plugin that does real work on the Project uses `node:fs`, `Bun.spawn`, `Bun.$` or `Bun.file` directly, and they reach the Brain:
      - reads of Project files fail with ENOENT;
      - spawns in the Project directory fail;
      - spawns without a cwd run on the Brain;
      - writes fail, or land in the Brain's mirror tree and are wiped at the next sync.
      Only reads of the plugin's own `.opencode/` files work, against the mirror. The probe plugin returned a constant, so it didn't exercise any of this.
    - A configured plugin that imports from outside its own directory (for example `../../src`) isn't mirrored.
    - With several Sandboxes this works the same way, because each mirror is per path.
  - **Cleanup:**
    - The server is stopped, the herdr pane is closed, and the ssh master is closed.
    - The Brain's `/projects/honojs/hono` mirror is removed, so the Brain is back to no copy.
    - On `sbx-hono-2`, I removed `~/spike-seams-xdg`, `/tmp/oc-fs-agent-*` and `/tmp/oc-spawn`. It's clean at `552ea024`, and `info/exclude` is restored.
    - The new probe fixtures stay on the Sandbox, excluded from git. `.opencode/lib/word.ts` now says "medlar".
