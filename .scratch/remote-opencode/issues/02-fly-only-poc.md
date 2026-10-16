# Fly-only proof of concept

Type: prototype
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/sprite-poc` (scripts and the Task plugin; the Sprite itself is the artifact)

## Question

Does vanilla OpenCode on one Fly Sprite, reached only through the Sprite's private URL with OpenCode's stock web app, hold up as a daily driver? This is shape A of the [map](../map.md). Sprite facts are in [research/agent-host-options.md](../research/agent-host-options.md).

Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md): this Sprite is now the **Brain**. Working copies and Shell commands move to Sandbox Sprites, which are tested in [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md). Every check below still applies to the Brain, except the background-job check and Docker, which now belong to the Sandbox and moved to ticket 09.

Work in this order and measure everything on a real Sprite:

1. **Set up the Sprite.**
   - Create one Sprite.
   - Install Bun and a pinned OpenCode release.
   - Register `opencode serve` as a Sprite Service on the URL's HTTP port, with a server password.
   - Log in to GitHub and one model provider on the Sprite in whatever way is quickest. The product's credential choice is [Credentials and rebuild](04-credentials-and-rebuild.md).
2. **Build the Task plugin.** Write a global OpenCode plugin that holds a Sprite Task while any Session is busy and deletes it once every Session is idle or waiting on the User. Use a heartbeat, for example a 5 min expiry refreshed every minute. Record which OpenCode events mark busy and idle, and what happens if OpenCode crashes while holding the Task.
3. **Phone access.**
   - Open the private Sprite URL on the phone, sign in to Fly, and sign in to OpenCode (password or `opencode pair`).
   - Install the app on the home screen. Does the installed app keep both logins?
4. **Check and measure:**
   - Warm and cold wake through the URL, timed to OpenCode's first response.
   - The SSE stream `/api/event` through the Sprite URL: does it arrive unbuffered, does it survive 10 or more quiet minutes, and what happens to it when the Sprite pauses?
   - A long turn with the phone closed. With the Task held, does it complete? Without the Task, record what breaks. The expected result is that the model stream drops and OpenCode's restart recovery re-runs the step after the next wake.
   - A cold wake in the middle of a day's use: the Service restarts OpenCode, and Sessions, config and logins are intact.
   - Self-modification: the agent writes a global plugin, and it loads as in vanilla.
   - ~~A background Shell job, such as a dev server, when the Sprite pauses.~~ Moved to [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md), because Shell jobs now run in the Sandbox.
   - CPU and memory while awake-idle and during a turn, and the actual bill after a few days of real use.
5. **Gaps:** list what the stock web app lacks on a phone. This feeds [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md).

Outcome: go or no-go on Sprites, a reusable Task plugin, and measured inputs for [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md) and [Web Push from the Sprite](07-web-push-from-the-sprite.md).

## Comments

- Session 1 (2026-10-10), steps 1–2 done; measurements partial. Spike code is on `spike/sprite-poc` (`.worktrees/sprite-poc/sprite/`).
  - **Sprite:** `opencode`, at `https://opencode-xmsi.sprites.app` with URL auth `sprite` (`private_access: admins`). Ubuntu 26.04.1, 8 vCPU, 15 GiB reported, 99 GB disk. Bun 1.4.2, Node 24 and `gh` come preinstalled, and `sudo` needs no password. PID 1 is `tini`, so there's no systemd.
  - **Gotcha:** `sprite org auth` creates a randomly named Sprite and attaches a console. Destroy the extra one.
  - **OpenCode:** 2.0.26, installed with `curl -fsSL https://opencode.ai/v2/install | bash -s -- --version 2.0.26 --no-modify-path`. `~/.config/opencode/opencode.jsonc` sets `"update": "disable"`. `~/.config/opencode/service.json` holds hostname `127.0.0.1`, port 8080 and the password (mode 600). The laptop copy of the password is in the keychain as fnox `OPENCODE_SPRITE_PASSWORD`.
  - **Service:** `sprite-env services create opencode --cmd /home/sprite/.opencode/bin/opencode --args "serve,--service" --env "OPENCODE_DISABLE_AUTOUPDATE=1" --dir /home/sprite --http-port 8080`. It's listening about 0.6 s after start.
    - Use `serve --service`, not plain `serve`. Only the managed mode resumes interrupted turns at boot (`installRestartContinuity` runs only when `lifecycle` is set, in `packages/server/src/process.ts`).
    - Without a token, the URL returns a 302 to `sprites.dev/auth/sprite`. Whether the proxy reaches a server bound to `127.0.0.1` is still unverified.
  - **Gotcha:** the OpenCode CLI logs its argv to `~/.local/share/opencode/log/opencode.log`, so `opencode service set password <pw>` writes the password there in plain text. Write `service.json` directly instead. The first password was rotated and the log line removed.
  - **Gotcha:** some Sprites API `GET /v1/sprites/opencode` responses report `cold` with null `last_running_at`/`last_warming_at`, which looks like a replica without live state. `sprite/bin/sprite-status` skips them.
  - **Idle:** with `opencode serve` idle, the Sprite went warm 10–30 s after the last `sprite exec` ended. OpenCode's own outbound connections don't keep it awake. One warm pause lasted at least 2 h 50 min without going cold: the Service PID stayed the same and uptime was 55 min after 3 h of wall time.
  - **Events (2.0.26):** a turn runs from `session.execution.started` to `session.execution.succeeded`, `.failed` or `.interrupted`. `session.status` and `session.idle` are never emitted. Waiting on the User is bracketed by `permission.asked`/`permission.replied` and `form.created`/`form.replied`/`form.cancelled`.
    - The plugin context has no `session.active()` or form list. They exist over HTTP (`GET /api/session/active`), but not in the plugin API. `sprite/plugins/sprite-task.ts` therefore builds its state from events and reconciles it every minute through `session.get` (`time.idle`) and `permission.list`.
  - **Task plugin:** verified. It holds within 250 ms of `execution.started` and releases within 250 ms of the end event. A 3.5 min turn, including a 90 s `sleep` tool call, kept the Sprite `running` throughout, and the Sprite went warm the moment the Task was released.
  - **No Task:** the Sprite paused 10–30 s after the last exec ended, mid-turn, and the turn froze until the next wake. In one run the pause hit mid model stream and lasted 2 min. **The stream survived:** the whole response arrived after wake with `finish: stop`. The docs say connections drop on a warm pause, but they didn't here. Longer and cold pauses are untested.
  - **Docker:** `sudo apt-get install docker.io` works. `dockerd` has to be started by hand or as a Service because there's no systemd. `hello-world` runs, an nginx container answered on a mapped port over localhost, and container egress works.
  - **One HTTP port:** OpenCode takes the Sprite URL, so a dev server on the Sprite isn't reachable from the phone without extra proxying. OpenCode V2 has no preview proxy route.
  - **Free Zen models** (`opencode/ling-3.1-flash-free`) work without a login, but return frequent 429 `Endpoint is unavailable` errors that OpenCode retries.
  - **Remaining:** URL tests (needs a Sprites token or the browser), phone access, a crash while holding the Task, cold wake, self-modification, a background job across a pause, CPU and memory, the bill, and the gaps list.
- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). The Sprite `opencode` is also the Brain in [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md), so this ticket's remaining measurements are paused while ticket 09 runs. The background-job check moved to ticket 09. The Docker finding above now describes what a Sandbox can run.
- 2026-10-13, the User on steps 3 and 5: the stock web app works on the phone, but it can't be the daily driver. It has none of the Control plane features, and the User also wants Blueprint settings, Secret settings and a terminal emulator. That answers step 5: the gaps are the Control plane itself, collected in [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md). Step 3's home-screen login check no longer matters, because the installed app will be the PWA behind the Control plane's sign-in, not the stock app behind the private URL. This doesn't change the go or no-go on Sprites as the Brain's host. The URL measurements (wake times, the SSE stream) still apply, because the Control plane proxies to that URL.
- 2026-10-15: **the POC Brain Sprite `opencode` was destroyed at the User's request**, together with the Sandboxes `sbx-hono` and `sbx-hono-2`, to stop charges. Its Sessions, config and logins are gone. Remaining checks need a fresh Sprite built from `spike/sprite-poc`.

## Answer

Resolved 2026-10-16 with what's already known. The User chose not to run the remaining checks on stock `opencode serve`, because the Brain no longer runs it.

**Go on Sprites as the Brain's host.** The Brain is now our own server embedding OpenCode ([ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md)), not stock `opencode serve` with the stock web app, so this ticket's shape A no longer exists as written. Its checks were answered here or elsewhere:

- **Setup and Service:** done here, in session 1. A Sprite Service with a pinned OpenCode release (and, for the stock server, `serve --service` so interrupted turns resume).
- **Task plugin:** done here and carried over. The Task is held from `session.execution.started` to its end event, and a held Task keeps the Sprite `running`. Without it the Sprite pauses mid-turn. Its successor `brain.task` was tested on the seams server in [ticket 24](24-probe-brain-plugin-registration.md#answer): a single instance at `/srv/brain`, which rebuilds its state from the server's busy Sessions and survives a hot reload mid-turn and a server crash mid-turn.
- **Crash while holding the Task:** [ticket 24](24-probe-brain-plugin-registration.md#answer). The Task outlives the process until it expires, the Service restarts, and the turn resumes.
- **Self-modification:** replaced by [ticket 16](16-brain-plugin-placement.md#answer). Customizations in the User's Config repos load as in vanilla OpenCode, and changes to the product reach the Brain only through a release.
- **Phone access and gaps (steps 3 and 5):** the stock web app isn't the daily driver (the User, 2026-10-13). The gaps are the Control plane, in [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md).
- **Moved to [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md):**
  - wake latency through the URL, warm and cold;
  - the SSE stream through the URL and across a pause.

  A cold pause can't be forced (the Sprites docs: "you don't choose"), so a cold wake is measured when one happens.
- **Moved to the map's "Cost controls":** CPU and memory while awake-idle and during a turn, and the bill after a few days of real use.
- **Docker:** works on a Sprite (a Sandbox concern now). It has to be started by hand or as a Service, because there's no systemd.
