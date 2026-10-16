# Probe Brain plugin registration on the seams server

Type: task
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/brain-plugin-registration` (`sprite/seams/brain/`; raw runs in `brain/results/`)

## Question

Graduated from [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md#answer). Our server registers the Brain plugins through `SdkPlugins.register`, guards the `brain.*` IDs against config `remove`s in its `ConfigPluginSource` wrapper, and hot-reloads them. All of that was read in OpenCode's source (`packages/core/src/plugin/sdk.ts`, `supervisor.ts:39-44` and `151-161`, `internal.ts:272-274`) and never run. Test it on the seams server (`spike/path-routed-seams`, `sprite/seams/server.ts`) at its pinned release, with two throwaway Brain plugins: a `brain.probe` that has an RPC method and a tool, and a minimal `brain.task`.

1. **Reach:** after `register` at boot, the plugins are active at `/srv/brain`, at `~/.config/opencode`, and at a Project Location booted for the first time (`/api/plugin` at each). Check that `/srv/brain` boots at startup with no Project present.
2. **RPC:** `POST /api/rpc/brain.probe/<method>` with `x-opencode-directory: /srv/brain` works before any Project exists, and a Project-scoped call that passes the Project as an argument works too.
3. **Guard:** with `"plugins": ["-*"]`, then `["-brain.probe"]`, then `["-brain.*"]`, first in a Project's `.opencode/opencode.json` and then in the global config, `brain.probe` is removed without the guard and stays active with it. A non-guarded `brain.reset-tool` is still removable with the guard on.
4. **Hot reload:** re-import a changed `brain.probe` with a cache-busting URL and `register` it again. Every booted Location picks up the new version, and a broken version keeps the old one running.
5. **Mid-turn reload of `brain.task`:** reload it during a long turn. The new instance finds the busy Session when it starts and re-acquires the Task before the old one releases it, so the Sprite stays `running` throughout (poll its state from outside the Sprite, as ticket 09 did).

Outcome: each item confirmed or corrected, with any change to the design in [ticket 16's Answer](16-brain-plugin-placement.md#answer).

## Answer

Resolved 2026-10-16. Run on the seams server at 2.0.29, first on the laptop and then on a fresh Brain Sprite, `spike-24-brain`, which ran it as a Sprite Service with `/srv/brain`. Items 1–4 gave the same results on both. Item 5 ran on the Sprite only. The Sprite was destroyed afterwards. Projects were unrouted (`SPIKE_ROUTES=0`, no Sandbox), because registration, RPC and the guard never touch the routed seams. The code is in `sprite/seams/brain/` on `spike/brain-plugin-registration`: `loader.ts`, `guard.ts`, `plugins/{task,probe,reset-tool}.ts`, `probe-24.ts` and `turn-reload.sh`.

Items 1, 2 and 4 are confirmed. Items 3 and 5 are confirmed with a design correction each.

1. **Reach: confirmed.** The server calls `register` for `brain.task`, `brain.probe` and `brain.reset-tool` before any Location boots, then sends one `GET /api/plugin` to `/srv/brain`. With no Project present, `/srv/brain` boots in 240–260 ms. All three plugins are then `active` at `/srv/brain`, at `~/.config/opencode` and at a Project Location booting for the first time.
   - **Gotcha:** on a cold Location, the first `/api/plugin` returns `200` with `data: []` while activation is still running. About 0.5 s later the full list is there. On the Sprite, `brain.*` setup ran about 2 s after the boot request returned. The server has to wait until the `brain.*` plugins are `active` at `/srv/brain` before it reports itself ready to the Control plane.
2. **RPC: confirmed.** `POST /api/rpc/brain.probe/whoami` at `/srv/brain` answers before any Project exists. `brain.probe/project {"project": <dir>}` at `/srv/brain` reached the Project through `@remote-opencode/sandbox` and listed its files. The same RPC also works at a Project Location, but it's answered by that Location's own instance.
3. **Guard: confirmed, with a corrected mechanism.** Without the guard, every `remove` works as in source:
   - In a Project's `.opencode/opencode.json`, `-*`, `-brain.probe` and `-brain.*` switch the matching Brain plugins off in that Project only. `/srv/brain` is untouched, which confirms that Project config can't break a Control plane call.
   - In the global config, they also switch them off at `/srv/brain`, so a global `-*` kills `brain.task` and all Control plane RPC.

   With the guard, `brain.task` and `brain.probe` stayed `active` in all six cases at every Location checked. `-*` and `-brain.*` still removed `brain.reset-tool`, and `-*` still removed a plugin in the User's global `plugins/`.
   - **Correction to ticket 16:** the wrapper must not *drop* a matching `remove`. Dropping `-*` would also undo the User's removal of every other plugin. Instead it appends one `add <id>` per guarded ID that a remove matched, after all config operations (`guard.ts`). The supervisor treats an `add` whose target is a known plugin ID as "enable it again", so the guarded ID ends up on and everything else is removed as configured.
   - `-*` also removes OpenCode's own built-ins (`opencode.agent` and the rest). That's vanilla behaviour, and the guard leaves it alone.
   - The escape hatch is the server flag `SPIKE_BRAIN_GUARD=0` (or `POST /spike/brain/guard`).
4. **Hot reload: confirmed.**
   - **A good release:** importing `file://…/probe.ts?r=<n>` makes Bun evaluate the file again. Calling `register` with the same ID replaced it in every booted Location within about 120 ms, and each got a new instance.
   - **A file that fails to import, or that declares another `serverVersion`:** the loader never registers it, so the running version carries on untouched.
   - **A file whose `setup` throws:** the registry closes the old instance, the new one fails, and the registry then re-runs the *previous* version's setup as a fallback (`plugin.ts` `activate`). The old version keeps answering RPC, but as a fresh instance, and `/api/plugin` reports `brain.probe` as `failed` with the error. The next good release recovers.
   - **Side effect:** the registry keeps only the unchanged prefix of the plugin list. So reloading one Brain plugin also restarts every plugin after it in every Location: later Brain plugins, the User's config plugins and Project plugins. SDK plugins come after OpenCode's `pre` built-ins and before config plugins. `brain.task` also restarted whenever something ahead of it changed, about five times during the guard runs.
   - **Consequences:** register `brain.task` first, because re-registering an ID keeps its place. Every Brain plugin has to tolerate being restarted at any time, not only on a release.
5. **Mid-turn reload of `brain.task`: the Sprite stays `running`, but not in the order the design assumed.** The registry always closes the old instance *before* it sets up the new one. The new instance can't take over the Task before the old one lets go.
   - **What makes it work:** the new instance rebuilds its state at setup from `Session.Service.active`. Our server passes that to Brain plugins as a host function, because the plugin API has no `session.active` or list. It then `PUT`s the Task.
   - **The two unload rules, measured on the Brain Sprite with a 120 s `sleep` tool call and the reload 40 s in:**

     | Old instance on unload | Old cleanup → new `PUT` | Sprite during the turn |
     |---|---|---|
     | Keeps the Task (`keep`) | 25 ms, and the Task is never deleted | `running` from 10:11:26 until the turn ended, `warm` at 10:13:45 after the release |
     | Deletes the Task (`release`) | `DELETE` → `PUT` 7 ms | `running` throughout; `last_warming_at` stayed null until the turn ended |

   - **Design correction:** `brain.task` must not delete the Task on unload. It leaves the Task to the next instance, or to the Task's 5 min expiry if the server is gone. A 7 ms gap didn't pause the Sprite, but nothing guarantees that.
   - The `/srv/brain` instance saw the Project Location's `session.execution.*` events, as ticket 15 found. So only that instance acts, and the instances at other Locations do nothing.

### Edges (2026-10-16, same day)

Run on a new Brain `spike-24-brain` with a routed Sandbox `sbx-24`, Project `/projects/demo/app`. Both Sprites were destroyed afterwards. Code and logs are on the same branch (`brain/turn.sh`, `brain/edges/slow-tool.ts`, `brain/results/*edges*`, `brain/results/probe-24-brain-routed.json`).

1. **Brain plugins against a routed Project: same results as unrouted.** Items 1–4 matched line for line. The Project's `.opencode/opencode.json` was written on the Sandbox and read through the routed FSUtil. `brain.probe/project` at `/srv/brain` reached the Sandbox (`remote: true, host: sbx-24`).
2. **A Brain release while a Project plugin's tool is running: the turn is fine.** 17 s into a 40 s `slow_tool` call, a new `brain.probe` was registered. The Project plugin was cleaned up and set up again, as the prefix rule predicts. The running call still finished on the old instance (`aliveAtEnd: false`), its result reached the model, and the turn succeeded.
   - **The caveat:** the call ran to the end inside a plugin instance whose cleanup had already run. A tool that needs a resource its cleanup closes (a connection, a watcher) would fail mid-call. Project plugins are written against this.
3. **A cold wake in the middle of a turn can't be forced.** The Sprites docs say "you don't choose" between warm and cold. While a turn runs, `brain.task` holds the Task, so the Sprite never pauses. So a mid-turn cold wake is, in effect, the server process dying.
   - **The test:** `kill -9` of the server 12–30 s into a `sleep 90`/`sleep 45` shell call on the Sandbox, repeated six times.
   - **OpenCode's side worked every time.** The Service restarted, `SessionRestart` marked the tool call `aborted: Tool execution interrupted` and resumed the turn with a synthetic message, and the turn ended `succeeded`. `brain.task`'s new instance found the busy Session at setup, because the resume registers before the Brain plugins load, and `PUT` the Task again. The old Task was never released, so the Sprite stayed `running` throughout. The "first `active` may be empty" worry didn't happen.
   - **Problem 1: the restart waited for the Sandbox command.** The Sprite runtime restarts a crashed Service only once *every* process it started has exited. That includes the spawner's `ssh` clients, which are in their own process group and outlive the server, and the daemonised ssh ControlMaster (`ssh: …/cm-<sandbox> [mux]`) with its `sprite proxy`. So restarts took 39–76 s, as long as the Sandbox command had left to run. Once the ControlMaster had been started by the new boot, the Service didn't come back at all until it was killed by hand.
     - **Fix:** the Service wrapper (`run.sh`) no longer `exec`s the server. When the server exits, it kills those three kinds of process by command line. A group kill doesn't reach them. After the fix, the Service was back in 3–4 s. The next boot pays one ssh reconnect, about 8 s on the first Sandbox call.
   - **Problem 2: the interrupted command kept running and was run twice.** Killing the Brain's `ssh` client doesn't stop the command on the Sandbox. The resumed turn usually reruns the interrupted call, so two copies ran side by side; `ps` on the Sandbox showed both `sleep 45`. That's harmless for a `sleep`, but dangerous for a `git push`, a migration or a deploy.
     - **Fix:** every pid file on the Sandbox now carries the server's boot ID (`/tmp/oc-spawn/<boot>-<uuid>`). At startup, before `resumeSuspendedSessions`, the server runs `sweepLine()` on each Sandbox. It kills the process session of every earlier boot's pid file and deletes the file. After the fix: `swept sbx-24 {"killed":"1"}`, only the resumed copy ran, and `crash-marker-7.txt` has exactly one line.

   A real cold wake of the *Brain* kills every Brain process anyway, so it hits only problem 2. Problem 1 is for crashes. A cold wake of a *Sandbox* mid-turn can't happen while the Brain holds an ssh connection to it (ticket 09).
4. **Model note:** the free `opencode/mimo-v2.6-flash-free` sent `"40"` for a `Schema.Number` input, so the slow-tool fixture takes no arguments. After a crash, the model sometimes checked the marker instead of rerunning the command, so whether a command runs twice depends on the model. Only the sweep makes it safe.

Still untested: memory or CPU limits on the Brain, and two Sandboxes at once. Neither is a feasibility question.
