# Mounted Sandbox prototype

Type: prototype
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/sandbox-hybrid` (worktree `.worktrees/sandbox-hybrid`). The branch name predates the move away from the SDK host.

## Question

Graduated from [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md), rounds 1b and 1c, and revised after the docs check (see Comments). The design under test uses documented interfaces only:

- OpenCode runs unchanged on a **Brain** Sprite as `opencode serve --service`, registered as a Sprite Service.
- The Project's Working copy physically lives on a separate **Sandbox** Sprite. It's mounted on the Brain over SSHFS at the same path.
- A global plugin on the documented shell hook `create.before` sends every Shell command to the Sandbox.

Facts behind it are in ticket 08's comments. Measure everything on real Sprites.

1. **Setup.**
   - Create a Sandbox Sprite with `sshd` as a Sprite Service.
   - Install `sshfs` on the Brain and mount the Sandbox with `ProxyCommand="sprite proxy -s <sandbox> -W 22"`. The directory has the same path on both Sprites, e.g. `/projects/<owner>/<repo>`.
   - Record what credential the Brain needs and where it sits.
2. **Brain server.** Keep `opencode serve --service` as the Sprite Service. Check that a Project whose directory is an SSHFS mount gets the same Project identity, config discovery and `AGENTS.md` as a local checkout.
3. **Shell redirect plugin.**
   - `shell.hook("create.before")` rewrites each command to run on the Sandbox with the same `cwd` and the needed `env`.
   - Check that exit codes, stderr, timeouts, kills and background jobs behave as with a local shell.
   - Check that a dev server started this way is reachable through the Sandbox's Sprite URL.
   - Commands whose `cwd` is outside a mounted Project, such as the global config directory: does the plugin run them on the Brain or refuse them? Record the choice for [Config repo for Customizations and Blueprints](13-config-repo.md).
4. **Native features on the mounted files.**
   - read, write, edit, glob and grep;
   - a per-step snapshot, and reverting to an earlier message;
   - diffs and the file view;
   - `AGENTS.md` and a Project plugin from `.opencode/` in the repo;
   - Project identity;
   - the stock web app's terminal. OpenCode's Pty spawns locally through `bun-pty` (`packages/core/src/pty.ts:183`) and doesn't pass through the shell hook, so it should run on the Brain in the mounted directory. Confirm this, and record what that terminal can and can't do.
5. **Measurements**, on a real repository of typical size, against the same repository on the Brain's local disk:
   - one typical turn (read, edit, run tests);
   - the cost of a snapshot step;
   - grep and glob.
6. **Lifecycle.**
   - Does an open mount keep the Sandbox awake?
   - What happens to the mount and to running commands when the Sandbox pauses, warm or cold, and when the Brain pauses?
   - Does reconnecting work?
   - Should the mount exist only while a Session is active?
   - Does the Sandbox need its own Task while a Shell command runs, or do the Brain's Task and the open SSH session keep it awake?
   - A background job, such as a dev server or a watcher, when the Sandbox pauses warm and cold. This moved from [Fly-only proof of concept](02-fly-only-poc.md) and feeds [Previews and background jobs on a Sandbox](12-previews-and-background-jobs.md).
7. **Reset** (ticket 08 Q1).
   - The agent commits its work in progress and pushes it to a WIP branch.
   - The Sandbox is destroyed and recreated, the repository is cloned and checked out again, and the mount comes back.
   - Does OpenCode's revert history survive the Reset?

Outcome: go or no-go on the mount, and measured numbers. On a no-go, record what failed. A no-go reopens the map's "documented interfaces only" constraint and brings the SDK Workspace driver fallback (in the map's fog) back into play.

## Comments

- Session 1 (2026-10-12), setup in progress. The User chose to reuse the POC Sprite `opencode` as the Brain, which pauses ticket 02's remaining measurements. The Brain gets a dedicated org token, and the test repository is `honojs/hono`.
  - **Sandbox:** Sprite `sbx-hono` (label `sandbox`) took 0.36 s to create. It runs Ubuntu 26.04.1 with 8 vCPU, Bun, Node and Git, but no `rg` or `sshd`.
    - `sprite/sandbox/setup-sandbox.sh` installs `openssh-server` and `ripgrep`. It runs a key-only `sshd` on `127.0.0.1:2222` as the Sprite Service `sshd`, through a wrapper that recreates `/run/sshd`, and creates `/projects` owned by `sprite`.
    - `honojs/hono` is cloned at `/projects/honojs/hono`: 583 tracked files, 7 MB, `.git` 12 MB. `pnpm install` with pnpm 12.6.0, installed under `~/.local`, took 6 s; `node_modules` is 933 MB.
  - **Brain:** `sshfs`, `fusermount3` (setuid) and `rg` installed. `/dev/fuse` is present and `fuse` is in `/proc/filesystems`. The `sprite` CLI is installed at `~/.local/bin/sprite`, not yet authenticated, and `/projects` exists. OpenCode is 2.0.26, and its database is `~/.local/share/opencode/opencode.db`.
  - **Packages:** `@opencode/sdk`, `server`, `core`, `plugin`, `util` and `schema` are on npm at 2.0.26 and 2.0.27. `@opencode/cli` ships only the binary, so its `server-process` and web UI can't be imported.
  - **Host question raised with the User:** the documented SDK opens no listener (see ticket 08). Serving the API needs the undocumented `@opencode/server/process` `start()`, which is what `opencode serve` calls minus the web UI and service registration, or `createRoutes` with a hand-written listener.
- **Docs check (2026-10-12):** only documented interfaces are used from here on. The proposal below is waiting on the User's go.
  - OpenCode documents `opencode serve` as the way to "run OpenCode on a shared, always-on, or remote host … under a supervisor" ([CLI › Web](https://opencode.ai/v2/docs/cli/web/)).
  - OpenCode documents the plugin hooks this design needs ([Build › Plugins](https://opencode.ai/v2/docs/build/plugins/)):
    - the shell hook `create.before`: "modify shell commands, working directories, timeouts, executables, or environment variables before execution";
    - tool transforms (`update`, `remove`) and `execute.before`: "inspect or replace tool input";
    - location-scoped VCS providers.
  - The SDK is documented for embedding, with no listener ([Build › SDK](https://opencode.ai/v2/docs/build/sdk/)).
  - Fly documents Services, the Sprite URL, SSHFS through `sprite proxy`, and checkpoints (links in ticket 08).
  - **Proposal:** the Brain keeps `opencode serve --service` unchanged, and step 2's SDK host is dropped. A global plugin on the shell hook sends commands to the Sandbox, and the Working copy is mounted over SSHFS. Everything else in steps 1 and 3–7 stays.
  - **Accepted** by the User on 2026-10-12 ("ok so create a handoff so we reconfigure the map with this new design"). The ticket was retitled from "Hybrid Sandbox prototype" and step 2 rewritten.
  - **Blocker:** the User has to create a dedicated token at sprites.dev/account and store it with `fnox set SPRITE_SPIKE_TOKEN` in `.worktrees/sandbox-hybrid`, where `fnox.toml` already declares it. The Brain's `sprite` CLI isn't authenticated until then.
  - **Uncommitted on `spike/sandbox-hybrid`:** `sprite/sandbox/setup-sandbox.sh` and the `fnox.toml` entry.
- Re-scoped 2026-10-12 when [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md) resolved:
  - Step 3 records where commands outside a mounted Project run.
  - Step 4 checks the stock terminal (Pty).
  - Step 6 asks whether the Sandbox needs its own Task, and takes over the background-job check from ticket 02.
  - The outcome no longer asks for SDK overrides. The blocker above (the `SPRITE_SPIKE_TOKEN`) still stands.
- 2026-10-12, from [Glossary and pivot ADR](03-glossary-and-pivot-adr.md): this ticket's outcome decides [ADR 0003](../../../docs/adr/0003-working-copy-on-mounted-sandbox.md), which is now `proposed`. On a go, set it to `accepted`. On a no-go, mark it superseded and reopen "documented interfaces only" in [ADR 0002](../../../docs/adr/0002-opencode-unchanged-on-brain-sprite.md). Step 7's "Session branch" is now a **WIP branch** (see `CONTEXT.md`).
- 2026-10-12, from [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md): three checks to add.
  - **Worktrees (step 4):** one Sandbox is shared by all of a Project's Sessions, and isolation comes from OpenCode worktrees inside the mount (e.g. `/projects/<owner>/<repo>/.worktrees/<name>`). Check that the stock Git worktree strategy creates and removes one over SSHFS, and that the shell hook runs its commands in the right directory on the Sandbox.
  - **Build, then swap (step 7):** push a WIP branch per Working copy and create the replacement under a new name. Recreate the worktrees at the same paths, then remount and destroy the old Sandbox. Check whether a failed build can fall back to remounting the old one.
  - **Project identity after a re-clone:** does cloning the repository again at the same path on a new Sandbox keep OpenCode's Project identity, so old Sessions reattach?
- 2026-10-12, from [Config repo for Customizations and Blueprints](13-config-repo.md): step 3's choice is made. The shell-hook plugin runs a command on the Brain when its working directory is inside `~/.agents` or `~/.config/opencode` (the User's Config repos), and refuses any other command whose working directory is outside a mounted Project. Build it that way and check both paths. How the plugin itself loads without living in the User's config repo is [Loading Brain plugins outside the Config repos](15-brain-plugins-outside-config-repos.md); for the prototype, a file in `~/.config/opencode/plugins/` is fine.
- 2026-10-13, from [Loading Brain plugins outside the Config repos](15-brain-plugins-outside-config-repos.md): a file in `~/.config/opencode/plugins/` is still fine for the prototype. Two things to know. First, a Project's `.opencode/opencode.json` with `"plugins": ["-*"]` (or `-<id>`) switches the shell hook off for that Project, and its commands then run on the Brain over the mount. If convenient, check this once. Second, if the plugin is loaded instead from a root `/opencode.json` (option B in [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md)), OpenCode's source skips that file when the Location is exactly `~/.config/opencode`, so the hook wouldn't load there.
- 2026-10-13, from [Credentials and rebuild](04-credentials-and-rebuild.md#answer): step 1's "what credential the Brain needs" is decided for the product. It's a restricted Sprites token for the prefix `sbx-`, held on the Brain (encrypted in fnox in the build, any local store for the prototype), which covers `sprite proxy` for SSHFS and SSH. The Sandbox holds no Sprites token and no GitHub token. In the product, `git` runs through a Custom API Connector admitted by the label `github`, but a token on the Sandbox is fine for the prototype. The Connector paths are tested in [Probe GitHub Connectors for gh and large clones](17-probe-github-connectors.md).
- Session 2 (2026-10-13), steps 1 and 3 done, step 2 partly done. Code is on `spike/sandbox-hybrid` (commit `23e474e`).
  - **Credential:** the User created a restricted Sprites token for the prefix `sbx-`, stored as fnox `SPRITE_SPIKE_TOKEN`. From the laptop it lists only `sbx-hono` and is refused on `opencode` ("sprite name must start with 'sbx-'"). On the Brain it sits in `~/.config/sprite-spike/token` (mode 600). The ssh `ProxyCommand` wrapper `~/.local/bin/sandbox-proxy` reads it into `SPRITE_TOKEN`, so it never appears in argv. The Brain's SSH key is `~/.ssh/id_ed25519`, and its public key is in the Sandbox's `authorized_keys`. Setup is `sprite/brain/setup-brain.sh <sandbox> [<path>]`.
  - **Mount:** `sshfs sbx-hono:/projects/honojs/hono /projects/honojs/hono -o reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,idmap=user` works through `sprite proxy -W 127.0.0.1:2222`. The first SSH connection takes 1.4 s. The mount survives the `sprite exec` that started it. With a cold cache, `git ls-files` (583 files) takes 42 ms and `rg -l` over `src` takes 0.57 s.
  - **Shell redirect:** the plugin `sprite/plugins/sandbox-shell.ts` (`create.before`) changes the **shell executable**, not the command. OpenCode records and shows `info.command` after the hook, so rewriting the command would replace what the User sees with an ssh line. The swapped-in shell is `sprite/brain/sandbox-shell`, which OpenCode calls as `<shell> -c <command>`. It gets its routing from `SANDBOX_*` env vars and runs `ssh <sandbox> sandbox-run <b64 cwd> <b64 cmd> <b64 env>`. The plugin decides by the working directory:
    - inside a `fuse.sshfs` mount (read from `/proc/self/mounts`): the Sandbox;
    - inside `~/.agents` or `~/.config/opencode`: the Brain;
    - anywhere else: exit 126 with a message.
    - All three paths are verified through OpenCode's own `/api/shell`.
    - Env forwarded: variables that differ from the server's own env (here `TERM` and `OPENCODE_TERMINAL`). The Brain's PATH and HOME are not forwarded.
  - **Behaviour matches a local shell:** exit codes, combined stdout and stderr, and quoting (`a b'c$x` round-trips) all come back unchanged. `DELETE /api/shell/:id` and OpenCode's own `timeout` (status `timeout` at 2004 ms) both kill the remote process group. A `nohup … &` background job outlives its command. Nothing leaks on either side.
    - Kill is done like this: `sandbox-shell` feeds ssh a pipe that never writes, and OpenCode kills the whole process group, so the SSH channel closes. `sandbox-run` watches the channel's stdin and sends `TERM` (then `KILL` after 3 s) to the command's `setsid` group. Remote kill took about 290 ms.
  - **PATH on the Sandbox:** `/.sprite/bin` (node, bun and the language tools) comes from `sprite exec`'s environment, not from a profile. A login shell's `/etc/profile` resets PATH, so `sandbox-run` prepends `~/.local/bin:/.sprite/bin` inside the login shell.
  - **Latency per command:** about 340 ms with a new SSH connection each time, about 85 ms with `ControlMaster auto` and `ControlPersist 10m`. The open master may keep the Sandbox awake; that's for step 6.
  - **Gap, the first command in a cold Location:** a bare `POST /api/shell` sent to a Location whose plugins haven't loaded yet runs **on the Brain**. It reproduces every time on a fresh Location (the first call shows shell `/usr/bin/bash`, the second goes to `sbx-hono`). The HTTP shell handler doesn't wait for `Plugin.awaitActivation`. Session shells, prompts and model turns do (`packages/core/src/session/shell.ts`, `session/prompt.ts`). `POST /api/session/:id/shell` in a fresh Location went straight to the Sandbox. The agent and the PWA's Session shell are therefore safe; only a direct `/api/shell` client is exposed. The command then runs on the Brain over the mount, so it still sees the right files, but with the Brain's toolchain. This affects the product's design for any `/api/shell` caller.
  - **Step 2:** OpenCode creates a Location per directory under the mount and loads global plugins there. Project identity, config discovery and `AGENTS.md` haven't been compared with a local checkout yet.
  - **Blocker for steps 4–5:** the Brain has only the free `opencode` provider (frequent 429s in ticket 02). Real turns for the native-feature checks and the measurements need a working model provider on the Brain.
- Session 2, continued (2026-10-13), step 4 partly done, first step 6 finding.
  - **Model:** the free default `opencode/cat-jam-free` works for probe turns, with no 429s at one turn at a time (the User's suggestion: send fewer requests). A four-step turn (read, edit, shell, reply) took about 10 s.
  - **read, edit and shell in a real turn:** read and edit went through the mount. The shell tool ran on `sbx-hono` (the reply shows `hostname` = `sbx-hono`, and the plugin logged the route). The agent's own shell path waits for plugin activation, so the cold-Location gap above didn't arise.
  - **Snapshots and revert:** per-step snapshots work on the mounted files. The edit step records `src/hono.ts` between two tree hashes. The snapshot store is on the **Brain** (`~/.local/share/opencode/snapshot`, 452 KB after two turns; `node_modules` isn't included), so a Sandbox Reset won't remove it (relevant to step 7).
    - `POST /api/session/:id/revert/stage {messageID, files: true}` against the turn's **user** message restored the file in 1.5 s. The first stage in a Session took 6.8 s, presumably the first capture over SSHFS; that needs measuring in step 5. `DELETE …/revert` reapplied the edit in 0.1 s. `…/revert/commit` left the Sandbox's tree clean.
    - Gotcha: `stage` undoes only assistant messages *after* `messageID`, and `commit` deletes that message and everything after it. Staging at the edit's own message changes nothing, and committing it throws away the history. Always revert to the user message, as the UI does.
  - **The Brain goes cold soon after a turn:** about a minute after the turn released its Task, the Brain was rebooting (up 0 min at 15:45:16; the Service restarted at 15:45:10). On ticket 02 the warm pause had lasted hours. A cold boot drops the SSHFS mount, and OpenCode comes back with Projects whose directories are empty mount points. The product needs a boot-time remount, for example a Sprite Service that mounts every Project's Sandbox before or alongside `opencode`. Whether the open SSH master (`ControlPersist`) or the mount made the cold pause more likely is still unknown. It's now part of step 6.
- Session 2, continued (2026-10-13): **step 2 done**, **step 4 done apart from timing**. Commit `3a8cda2`.
  - **Control copy:** `honojs/hono` at the same commit, cloned to the Brain's disk at `/home/sprite/control/honojs/hono`. Its commands run on the Brain through a spike-only list of extra roots (`~/.config/sprite-spike/brain-roots`). `sprite/sandbox/project-probe.sh` puts identical `AGENTS.md`, `.opencode/agents/probe.md` and `.opencode/plugins/project-probe.ts` files in both copies, excluded through `.git/info/exclude`.
  - **Step 2, the mounted copy behaves like a local one:** same Project ID; the Project agent and the Project plugin both load; `AGENTS.md` is in context (both copies answered the probe word). The first `GET /api/agent` in a fresh Location left out the Project agent, and the next call included it. That's the same cold-Location race as below, and it happened on the local copy too.
  - **Project identity comes from the git remote**, not the path: `Hash.fast("git-remote:github.com/honojs/hono")` (`packages/core/src/project.ts`, which falls back to the root commit). So a re-clone from the same remote, at any path on any Sandbox, keeps the Project ID. That answers the identity half of step 7 in principle; a real Reset still has to confirm it. Side effect: every clone of the same remote is one Project. Here the control copy and the mount share Project `8bbf308d…`, and OpenCode treats them as two directories of the same Project.
  - **OpenCode's own git runs on the Brain over SSHFS.** Project discovery, `vcs/*`, snapshots and the stock worktree strategy don't go through the shell hook. Best of three:
    - `vcs/status`: 493 ms on the mount against 67 ms local;
    - `vcs/diff` (working copy): 850 against 118 ms;
    - `vcs/diff` (branch): 905 against 141 ms.
    - About 7× slower, but under a second for this repository.
  - **Diffs and the file view** report the same files and patches as the local copy.
  - **Worktrees:** by default the git strategy creates them in `~/.local/share/opencode/worktree/<id6>/`, which is **on the Brain's disk**. The plugin would then refuse their commands and the files wouldn't be on the Sandbox. Brain config `"worktree": { "directory": ".worktrees" }` resolves against the Location's Project directory and puts them inside the mount. The Sandbox's `git worktree list` sees them at the same path, and the shell tool routes inside them correctly.
    - Cost: create 13.4 s and remove 3.5 s, against 0.21 s and 0.19 s for the same `git worktree add`/`remove` run on the Sandbox. The stock strategy checks every file out over SSHFS.
    - Fix: a worktree-strategy Brain plugin (`ctx.worktree.transform`, documented) that runs `git worktree add`/`remove` on the Sandbox over ssh.
    - In the product, `worktree.directory` is a Brain-wide setting, which belongs to [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md). Also exclude `.worktrees/` in the Working copy (done here with `.git/info/exclude`).
    - `DELETE /api/worktree` needs `projectID`, `directory` and `force` in the body.
  - **Terminal (Pty):** by default it opens on the **Brain** in the mounted directory (`hostname` = `opencode`), and `node` is the Brain's. The Brain's toolchain sees the Sandbox's files over SSHFS, so it works, but it doesn't match the shell tool.
    - Fix, verified: Brain config `"shell": "/home/sprite/.local/bin/sandbox-login"` (`sprite/brain/sandbox-login`). Pty uses the configured shell when the client gives no `command`. The wrapper `ssh -tt`s to the Sandbox at the same path when the working directory is in a mount, and starts a login bash on the Brain otherwise. The shell tool's Brain-side commands (`-c`) go to plain bash. Verified over the Pty WebSocket the web app uses (`sprite/bin/pty-probe.ts`):
      - in the mount: prompt `sprite@sbx-hono`, the Sandbox's `node`;
      - in a Config repo: on the Brain;
      - the shell tool is unaffected.
    - The Sandbox needs `/etc/profile.d/zz-sprite-path.sh` (added to `setup-sandbox.sh`), because `/etc/profile` drops `/.sprite/bin` from login shells over ssh.
    - `pty.create` also accepts an explicit `command` and `args`, so the PWA can open a Sandbox terminal without depending on config.
  - **Cold-Location race, now seen three times:** the first `/api/shell`, the first `/api/pty` and the first `/api/agent` in a Location that hasn't activated its plugins yet all miss what plugins provide (the shell hook, the configured shell, Project agents). Agent turns and Session shells wait for activation and are fine. For the PWA, warm the Location first through an endpoint that waits for activation (`/api/vcs` and plugin RPC do), or pass an explicit `command` to `pty.create`. That's an input for [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md).
  - **Not yet checked:** turning the Project's plugins off with `"plugins": ["-*"]`.
  - **Opting out, verified:** `.opencode/opencode.json` with `{"plugins": ["-*"]}` in the Working copy switches the shell hook off for that Project. A Session shell then ran on the Brain (`hostname` = `opencode`) over the mount, and removing the file put routing back (`sbx-hono`). So a repository's own config can move its commands out of the Sandbox. Input for [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md).
- Session 2, continued (2026-10-13): **step 5 done**. `honojs/hono` (569 tracked files), with the mount compared against the control copy on the Brain's disk. Best of three unless noted. Helper: `sprite/bin/oc-turn-times <dir> <session>`.
  - **A typical turn** (read `src/http-exception.ts`, add a JSDoc line, run its tests twice, reply), one turn each on `opencode/cat-jam-free`:

    | | Mount | Local |
    |---|---|---|
    | whole turn | 12.9 s | 12.2 s |
    | read | 36 ms | 33 ms |
    | edit | 45 ms | 30 ms |
    | shell (vitest) | 2.3 s and 2.2 s, on the Sandbox | 3.8 s and 3.3 s |

    The model's share varies by seconds between runs, which is more than the mount adds. Outside OpenCode, three vitest files took 3.3–4.7 s on the Sandbox against 3.7–4.2 s locally, so tests run at native speed.
  - **Snapshots** (the same `git add -A` + `write-tree` as the snapshot store, with a scratch git dir):

    | | Mount | Local |
    |---|---|---|
    | first capture | 4.8 s | 0.3 s |
    | per step, no change | 204 ms | 24 ms |
    | per step, one change | 199 ms | 23 ms |

    That's about 0.2 s added to every step, and about 5 s to the first capture in a Session (matching the 6.8 s first revert stage).
  - **grep and glob** (OpenCode runs `rg` on the Brain, over the mount):

    | | Mount | Local | Native on the Sandbox |
    |---|---|---|---|
    | `rg -n HTTPException` | 571 ms | 20 ms | 20 ms |
    | `rg --files -g '**/*.test.ts'` | 216 ms | 18 ms | 16 ms |
    | `rg -uu` in `node_modules/zod` | 458 ms | 19 ms | 18 ms |

    12–28× slower and about linear in the files walked, so a repository ten times this size would take seconds per grep.
  - **Verdict for step 5:** on a repository this size the mount is fine. The costs that grow with size are grep and glob, `vcs/*` and the first snapshot, plus worktree creation (step 4). All of them run on the Brain over SSHFS. The fix, all through documented interfaces: tool transforms (`execute.before` or replacing `grep`/`glob`) that run `rg` on the Sandbox over the existing SSH master, and a worktree strategy that runs `git worktree` there. Snapshots and `vcs/*` have no hook and stay on the mount.
- Session 2, continued (2026-10-13): **step 6 done, except a cold Sandbox pause**, and step 3's last check done. Commit `445d089`. States were polled from the laptop through the Sprites API, which doesn't wake either Sprite (`sprite/bin/watch-pair`). Times are UTC.
  - **An open mount keeps the Sandbox `running` indefinitely, even while the Brain is paused.** From 15:53:16 to 16:07:59 the Sandbox stayed running with the mount idle and the Brain `warm` from 16:06:03. It went `warm` within a second of the Brain's `sprite proxy` process being killed. Inside the Sandbox, only the `sftp-server` session was connected. A background process (a `nohup` dev server) does **not** keep it awake: with the dev server running, the Sandbox paused the moment the tunnel closed (16:23:51).
  - **What a Brain pause does to the tunnel:**
    - The Sandbox's `sshd` (`ClientAliveInterval 30`, default count 3) drops the session about 105 s into the pause ("Timeout, client not responding" at 16:12:00 after a pause from 16:10:13, and at 16:17:49 after one from 16:16:03).
    - A foreground command running at that moment gets `TERM` from `sandbox-run`'s watcher (D2: a 200 s command got `term 16:17:49`). OpenCode records it as **exit 255** (ssh) when the Brain wakes, not as a kill.
    - A command that finishes inside that window completes normally (D1: a 90 s command finished during a Brain pause, and OpenCode recorded exit 0 at the next wake).
    - **The Sandbox still doesn't pause after `sshd` drops the session.** The paused Brain's frozen `sprite proxy` client keeps the tunnel registered at the Sprites layer. With nothing connected inside the Sandbox, it stayed `running` until 16:22:03, the second the Brain woke and the stale client died.
  - **Reconnect:** `sshfs -o reconnect` recovers by itself after a dropped session. The first access after a Brain pause stalled 5.6 s, and the first shell command took 1.6 s (a new SSH master). Mounting against a `warm` Sandbox took 0.7 s including its wake. A **cold** Brain loses the mount entirely (see above).
    - Gotchas: `fusermount3 -u` needs `/etc/mtab`, which the Brain lacks (`sudo ln -sf /proc/self/mounts /etc/mtab`). Unmounting leaves the mount's `sprite proxy` process running, and that still holds the Sandbox awake, so kill it too. With `ControlMaster auto` in the Host block, sshfs's reconnect joined the shell commands' SSH master (one `Accepted` for both). Give sshfs `-o ControlMaster=no` so the mount and the commands have separate lifetimes.
  - **Answers to step 6:**
    - Does an open mount keep the Sandbox awake? **Yes, always**, including while the Brain sleeps. So the mount, and the SSH master, should **exist only while the Project has an active Session**. A Brain plugin should mount on the first Session activity in a Project, and unmount and kill the proxy once every Session in it has been idle for a few minutes, *before* the Brain pauses. The Task plugin's busy and idle tracking is the natural place to hang this. Otherwise every Project's Sandbox runs, and bills, around the clock.
    - Does the Sandbox need its own Task while a command runs? **No.** The open tunnel holds it awake. The risk is the opposite one.
    - Commands that run outside a turn (Session `!` shell, or the PWA) with no Task held die about 105 s into a Brain pause. Either hold the Brain's Task while any Shell command is running (`shell.created` until `shell.exited`, both on the event stream), or raise `ClientAliveCountMax`.
  - **Background jobs across a warm Sandbox pause:** a dev server started through OpenCode with `nohup … &` survived (same PID 10019). A request to the Sandbox's URL woke it and got a 200 in 0.19 s.
  - **Step 3, previews:** that dev server, bound to `0.0.0.0:8080`, answers on the Sandbox's own URL `https://sbx-hono-xmsi.sprites.app` with `Authorization: Bearer <sbx- token>` (200 in 0.2 s); without the token, a 302 to sign-in. Input for [Previews and background jobs on a Sandbox](12-previews-and-background-jobs.md) and [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md).
  - **Not tested:** a **cold** Sandbox pause, because there's no documented way to force one. Expected: the mount reconnects to a freshly booted Sandbox (sshd is a Service), background jobs are gone, and files on disk survive.
- Session 2, continued (2026-10-13): **step 7 done, apart from the failed-build fallback**, and the **cache-coherence problem** found. Commit `0465462`.
  - **Reset by build, then swap** (`sprite/brain/reset-sandbox.sh <old> <new> <path>`, run on the Brain), 56 s in total:
    - WIP per Working copy, 1 s: the main checkout and the worktree `.worktrees/reset-wt` each commit everything to `wip/<name>-<stamp>`, then `reset --mixed` so the old Sandbox is left as it was. The WIP branches travel as a `git bundle` through the Brain, standing in for a push through the GitHub Connector; we have no write access to `honojs/hono`.
    - Create `sbx-hono-2` (0.3 s), then `setup-sandbox.sh`, about 38 s (apt).
    - Clone the same `origin`, fetch the bundle, restore each Working copy's tree and index uncommitted (`read-tree -m -u wip/…` then `reset --mixed <base>`), recreate the worktree at the same path, `pnpm install`: 16 s.
    - Swap: unmount, kill the old proxy, mount `sbx-hono-2` at the same path: 1 s.
  - **Results:**
    - Both Working copies' uncommitted diffs and a new untracked file came over byte for byte (same md5).
    - The WIP branches exist on the new Sandbox.
    - **Project identity unchanged** (`8bbf308d…`, from the remote).
    - The old Session reattaches, and its shell commands route to `sbx-hono-2` with no change to the plugin, because routing reads the mount source.
    - **Lost:** untracked files the repository *ignores* or excludes (`AGENTS.md` and `.opencode/` here, via `.git/info/exclude`). `git add -A` skips them, so `.env` files and other local-only config don't survive a Reset. The product needs a rule for them, such as a Project setup that recreates them, or Secrets.
    - `.git/info/exclude` isn't carried over either. The product's base setup must exclude `.worktrees/` itself.
  - **Gotcha: a restricted Sprites token can't set labels on create** (`Error: restricted tokens cannot set labels`). Ticket 04 admits Sandboxes to the GitHub Connector by the label `github`, so a Brain holding only its `sbx-` token can't create a Sandbox the Connector admits. Either label it another way, for example from the Control plane's `brain-` token if that can, or admit by name prefix. This affects [Credentials and rebuild](04-credentials-and-rebuild.md) and [Probe GitHub Connectors](17-probe-github-connectors.md).
  - **Revert across a Reset:** inconclusive here, because the probe turn's edit was never in a snapshot (see below). The mechanism should work: the snapshot store is on the Brain, keyed by Project ID and directory path, and both are unchanged after the swap. The step 4 revert wrote through the mount correctly. A turn whose edit *is* captured still needs to be reverted after a Reset.
  - **Not tested:** falling back to the old Sandbox when the build fails. `sbx-hono` is still there, paused, for that test. Destroy it afterwards.
  - **Cache coherence: the mount shows stale data right after a Sandbox command changes a file.** This is the most important result of the ticket.
    - **How it was found:** the probe turn's `edit` tool failed, and the model made the change through the shell (`cp` on the Sandbox). Every step snapshot stayed at the pre-turn tree (`start == end`, `files: []`; the store holds the old blob `7915cc…`), so revert can't undo it. The end-of-step capture runs right after the command returns, while the Brain still sees the old size, mtime and contents.
    - **Direct test:** append on the Sandbox, then `stat` or `tail` on the Brain at once. Default mount: visible 1 time in 5, stale contents at +0 s, fresh by about +2 s.
    - **Consequences:** a snapshot can miss a shell-made change, so revert silently can't undo it. `read`, `grep`, `glob` or `edit` straight after a shell command (`sed -i`, codegen, a formatter, `git checkout`) can see the old file. An `edit` against a stale file can then overwrite the command's change. Edits made through OpenCode's own tools are written by the Brain and are coherent (the step 4 revert worked).
    - **Mount options tried** (grep, glob, `vcs/status`; default first):

      | options | visible at once | grep | glob | `vcs/status` |
      |---|---|---|---|---|
      | default | 1/5 | 742 ms | 226 ms | 409 ms |
      | `attr_timeout=0,entry_timeout=0` | 1/5 | 632 ms | 233 ms | 575 ms |
      | `dir_cache=no` | 1/5 | 715 ms | 359 ms | 2.8 s |
      | `dcache_stat_timeout=0` | 1/5 | 721 ms | 211 ms | 2.4 s |
      | `dcache_timeout=1,attr_timeout=1,entry_timeout=1` | 0/5, and 2/5 after waiting 1.1 s | 659 ms | 318 ms | 545 ms |
      | `dir_cache=no,attr_timeout=0,entry_timeout=0` | **5/5** | 2.5 s | 1.1 s | **9.5 s** |

      Only turning both the kernel's and sshfs's caches off is coherent, and it makes `vcs/status` 23× slower. Bounded caching plus a wait isn't reliable.
    - **Options for the decision:**
      - (a) A no-cache mount, plus tool transforms that run `grep`/`glob` on the Sandbox. `vcs/*` and snapshots have no hook, and would cost about 10 s per status and per snapshot on this small repository.
      - (b) Keep the cached mount, and after every Sandbox command have `sandbox-shell` invalidate the Brain's view before returning. sshfs has no invalidation interface, so this would mean remounting, or a no-cache mount used only for the moments after a command. Both are untested.
      - (c) Replace the mount with a file sync (for example two-way sync of the Working copy onto the Brain's disk). Snapshots, `vcs`, grep and glob would then be local and fast, and shell commands would wait for the sync to settle. That's a different design, and it reopens ADR 0003.
      - (d) The SDK Workspace driver fallback, whose file operations go through the Sprites `/fs/*` API. It needs undocumented interfaces.
    - ADR 0003 can't be accepted until one of these is chosen and tested.
- 2026-10-14, after discussing the cache-coherence finding with the User: options (a) and (b) aren't wanted, and the User rejected (c) (sync). The decision waits on (d), the Workspace driver, which is now spiked in [Workspace driver spike](19-workspace-driver-spike.md).
  - **Status of (d) upstream:** registration is SDK-only. `workspaceProviders` is taken by the embedded Effect and workerd hosts, `packages/sdk/src/promise.ts` omits it on purpose, and no docs page mentions it. [#45612](https://github.com/anomalyco/opencode/issues/45612) (open, assigned to jlongster) asks for `ctx.workspace.register(...)` or a config section, for Sprites.
  - **Coverage today:** `opencode serve`'s `ServerProcess.start()` calls `createRoutes(options, urls)` with no overrides, so it can't take a driver at all. Inside a Workspace Location, the driver gets the shell spawner and file overrides (commit `c50e39b7`). Core git still runs through the global `AppProcess` on the host, and so do snapshots, `vcs/*`, Project identity and worktrees. FileSystem resolve/read/list still read the host ([#44568](https://github.com/anomalyco/opencode/issues/44568), open).
  - **Parked alternative:** one OpenCode server per Sandbox, sharing a database and global config, with the Control plane routing per Project (the User's idea; see the map's fog). Revisit only if the spike fails.
  - This ticket stays `claimed` until the spike reports. Two step 7 leftovers are still open: the failed-build fallback (`sbx-hono` is kept for it), and reverting a snapshot-captured edit after a Reset.

## Answer

Resolved 2026-10-15. **No-go on the mount.** Setup, shell routing, native features, lifecycle and Reset all worked through documented interfaces. On `honojs/hono`, a typical turn on the mount was within noise of a local checkout. But **the mount isn't coherent.** For about 1–2 s after a Sandbox command changes a file, the Brain sees the old version, so a step snapshot can miss a shell-made edit and revert can't undo it. Only a mount with every cache off is coherent, and then `vcs/status` takes about 10 s. The User rejected the fixes: a no-cache mount, invalidating after each command, and a file sync. [Workspace driver spike](19-workspace-driver-spike.md) didn't replace the mount, and [Path-routed host seams](22-path-routed-host-seams.md) did. It is adopted as [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), which supersedes [ADR 0003](../../../docs/adr/0003-working-copy-on-mounted-sandbox.md).

Still useful under ADR 0004 (details in the session comments above):

- **Lifecycle:** an open SSH tunnel (`sprite proxy`) keeps a Sandbox `running` indefinitely, even while the Brain is paused, and a background job alone doesn't. The routed seams' ssh master and fs agent work the same way, so they should be open only while a Project has an active Session. A Brain pause drops the session about 105 s in (`ClientAliveInterval 30`), and a running foreground command comes back as exit 255.
- **Reset by build, then swap,** worked in 56 s. Project identity comes from the git remote, so a re-clone keeps it and old Sessions reattach. Ignored and excluded untracked files (`.env`, `.git/info/exclude`) are lost. A restricted Sprites token can't set labels when it creates a Sprite.
- **Cold-Location race:** the first `/api/shell`, `/api/pty` or `/api/agent` in a Location runs before plugins activate. Warm the Location first. This is an input for [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md).
- **Previews:** a dev server on `0.0.0.0` answers on the Sandbox's own URL with a `sbx-` bearer token, and it survives a warm pause.
- **A Project can turn off Brain plugins** with `"plugins": ["-*"]` in its `.opencode/opencode.json`. Verified. This is an input for [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md).

Dropped with the mount: the failed-build fallback, and reverting a captured edit after a Reset. Under ADR 0004 the snapshot store lives on the Sandbox and dies with a Reset. The paused Sprite `sbx-hono` was kept for the fallback test and can be destroyed.
