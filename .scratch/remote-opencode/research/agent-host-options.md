# Where to run OpenCode as a persistent cloud agent

**As of 2026-10-10.** A quick landscape check gathered with web search during charting. Primary docs are linked. Prices change, so re-check them before you commit.

## What "persistent execution" needs

1. A long-lived OpenCode server process that no platform timer kills mid-turn.
2. A durable disk for OpenCode's database, repos, config and logins.
3. A way for the phone to reach it.

Sleeping when idle is a cost optimisation on top of these three, not a requirement.

## Options

| Host | Disk | Kills a busy process? | Sleeps and wakes | Notes |
|---|---|---|---|---|
| Plain VM (DigitalOcean, Hetzner, …) | persistent | no | no, always on (resizing and snapshots are provider features) | Nothing to build; you patch the OS. |
| Fly.io Sprites | persistent ext4, synced continuously to object storage; 100 GB ceiling, billed per byte written ([lifecycle](https://docs.fly.io/sprites/concepts/lifecycle), [$0.50/GB-month](https://fly.io/sprites/claude-sandbox)) | not by a cap. It pauses when idle, and idle means no exec/console, TTY, open TCP connection or Service with open connections; a Tasks API holds it awake ([working with Sprites](https://docs.fly.io/sprites/working-with-sprites)) | a warm wake takes 100–500 ms with processes resumed mid-thought; a cold wake takes 1–2 s and Services restart; the URL wakes it on request and is private by default (token) ([services](https://docs.fly.io/sprites/concepts/services)) | 8 vCPU, platform-managed memory, compute billed only while awake, checkpoints and restore. |
| Namespace Devbox | persistent while stopped | **yes**: maximum duration of 4 h (Developer), 5 h (Team) or 24 h (Business), even when busy ([research](namespace-persistent-devbox.md)) | auto-stop; wakes through `devbox.so` or `start()` | Idle only counts SSH, a recent session or task markers. |
| Daytona sandbox | persistent by default; archived after 7 days stopped ([persistence](https://www.daytona.io/docs/en/persistence/)) | auto-stop after 15 min idle by default, and background processes don't count as activity; auto-stop `0` runs it indefinitely ([sandboxes](https://www.daytona.io/docs/en/sandboxes/)) | VM sandboxes auto-pause after 60 min and keep memory | |
| E2B sandbox | persistent through pause | **yes**: continuous runtime is capped at 24 h (Pro) or 1 h (Hobby); a pause/resume resets it ([persistence](https://docs.e2b.dev/sandbox/persistence)) | pause keeps memory; resume takes about 1 s | Paused sandboxes are kept indefinitely. |
| Cloudflare Containers | **ephemeral**: a fresh disk after every sleep; FUSE to R2 is possible but slow ([architecture](https://developers.cloudflare.com/containers/platform-details/architecture)) | no maximum runtime; `sleepAfter` defaults to 10 min ([FAQ](https://developers.cloudflare.com/containers/faq)) | DO-driven | At most 4 vCPU, 12 GiB and 20 GB disk ([limits](https://developers.cloudflare.com/containers/platform-details/limits)). |

## Reading

- Every option except a plain VM puts a lifecycle policy between the agent and its process: a hard cap (Namespace, E2B), activity rules that don't see an agent working on its own (Namespace, Daytona, and Sprites without a Task), or a disk that doesn't survive sleep (Cloudflare Containers).
- Sprites is the only sleeping option whose model matches OpenCode: a durable disk, a Service that restarts `opencode serve` on a cold wake, wake on request, and a Tasks API a plugin can hold while a turn runs. **UNVERIFIED:** whether Sprite URLs carry SSE.

## Sprites details (fetched 2026-10-10)

- **Pausing drops connections.** "Open TCP connections drop on the pause, even on warm", including "an agent's streaming API call". A warm-paused process resumes; a cold one starts over. A turn therefore needs a Task held while it runs. ([Keeping a Sprite running](https://docs.fly.io/sprites/keeping-sprites-running.md))
- **Tasks API:** HTTP/JSON on `/.sprite/api.sock` (virtual host `sprite`, or `sprite-env curl`). Use `POST /v1/tasks {name, expire}`, `PUT /v1/tasks/:name` to refresh and `DELETE` to release. A task lasts at most 1 h, so use a heartbeat; the docs suggest a 5 min expiry refreshed every minute. A Service launches the agent, and the agent registers a task while it works. ([same page](https://docs.fly.io/sprites/keeping-sprites-running.md))
- **URL:** `https://<sprite-name>-<org-id>.sprites.app/`, HTTPS to the Sprite's one HTTP service. It's private by default ("reachable only by members of your org, through the browser or with an org token"), and `sprite config update --url-auth public` removes all authentication. The update-sprite API has `url_settings.auth: sprite | public`, plus a field for who may access a sprite-authenticated URL. Outbound is unrestricted by default, and an optional DNS allowlist can tighten it. ([Networking](https://docs.fly.io/sprites/concepts/networking.md), [Update a sprite](https://docs.fly.io/sprites/api/sprites/update-a-sprite.md))
- **Pricing (iad):** CPU at $0.0385 per CPU-hour of *actual* usage (cpu.stat), memory at $0.021875 per GB-hour of actual usage, hot storage at $0.50/GB-month only while awake, cold storage at $0.02/GB-month while the data exists. Nothing is charged per Sprite. ([Fly pricing](https://fly.io/pricing.md))
- **Lifetime:** Fly's own comparison page says "Like Fly.io Sprites, Cloudflare sets no maximum container lifetime", which is a vendor claim that Sprites have no runtime cap ([Fly vs Cloudflare](https://fly.io/learn/fly-vs-cloudflare/)). Destroying a Sprite deletes its files and checkpoints irreversibly ([Working with Sprites](https://docs.fly.io/sprites/working-with-sprites)).
