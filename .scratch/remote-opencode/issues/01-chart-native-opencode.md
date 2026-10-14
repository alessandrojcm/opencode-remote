# Chart the native-OpenCode slice

Type: grilling
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

The `durable-runners` effort showed that OpenCode in a Durable Object works end to end, but its UX costs are too high for a daily driver (see that map's Decisions so far, especially tickets 34, 38, 40 and 41). Re-chart around vanilla OpenCode running natively on a persistent Linux host behind a PWA: settle the host, the destination, the hard constraints, and the first tickets.

## Answer

Decided in a grilling session (2026-10-09 to 2026-10-10). **Vanilla OpenCode runs as one server on one Fly.io Sprite. Shape A, the proof of concept, is Fly only. Shape B, the destination, adds a thin Cloudflare Worker for the PWA, sign-in, proxy and Web Push.**

- **Host:** one Sprite with `opencode serve` registered as a Sprite Service. All Projects and Sessions live in that one server, and its state lives on the Sprite's disk, which is continuously synced to Fly's object storage and has checkpoints. Destroying the Sprite deletes everything, checkpoints included.
- **Why not the others** ([research/agent-host-options.md](../research/agent-host-options.md)):
  - Namespace Devboxes stop at a maximum duration (4–24 h) even while busy.
  - E2B caps continuous runtime at 24 h.
  - Daytona doesn't count background processes as activity.
  - Cloudflare Containers wipe the disk every time they sleep.
  - A plain VM works but stays on all the time and has no checkpoints.
- **Sleep and wake:** the Sprite sleeps when idle and wakes on a request to its URL (warm in 100–500 ms, cold in 1–2 s). A pause drops open connections, a streaming model call included, so an OpenCode plugin holds a Sprite Task, with a heartbeat, while a turn runs.
- **Shape A (POC):** the phone opens the private Sprite URL (Fly org login) and uses OpenCode's stock web app. No Cloudflare.
- **Shape B (destination):** the phone talks to a Cloudflare Worker that serves the static Svelte PWA, handles sign-in, and proxies `/api/oc/*` to the private Sprite URL with a Fly token held as a Worker secret. The Worker also sends Web Push from the Sprite plugin's reports and keeps push subscriptions in KV. It stores nothing of record.
- **Round 2 questions:**
  - Q5 (client) and Q6 (push) are answered by the two shapes.
  - Q8 (Tunnel vs Tailscale) is dropped: the Sprite URL replaces both.
  - Q9–Q12 (Namespace sleep, wake, cap and size) are dropped.
  - Q1 (one User) carries into the destination; more Users goes to the fog.
  - Q2 and Q7 go to [Glossary and pivot ADR](03-glossary-and-pivot-adr.md); Q3 and Q4 go to [Credentials and rebuild on the Sprite](04-credentials-and-rebuild.md).

Graduated: [Fly-only proof of concept](02-fly-only-poc.md), [Glossary and pivot ADR](03-glossary-and-pivot-adr.md), [Credentials and rebuild on the Sprite](04-credentials-and-rebuild.md), [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md), [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md), [Web Push from the Sprite](07-web-push-from-the-sprite.md).

## Comments

- Grilling round 1 (2026-10-09, user):
  - Q1 **Where OpenCode runs:** a persistent Namespace Devbox, not a plain VM. Known from `durable-runners`: run length is plan-bounded (Developer 4 h, Team 5 h, Business 24 h); size S costs $0.004/min (about $0.24/h, about $170/month if never stopped); a stopped Devbox keeps its storage; this account allows one Devbox per user (`durable-runners` ticket 44). *Superseded in round 3.*
  - Q2 **Network path between the Worker and the Devbox:** try Cloudflare Tunnel first; Tailscale is the alternative. After the round, `devbox url expose` (Namespace's own `devbox.so` URLs, `private`/`workspace` access) turned up as a third candidate. *Superseded in round 3.*
  - Q3 **Isolation:** none beyond vanilla. The host is a Linux machine, and OpenCode works on it natively (worktrees when OpenCode makes them).
  - Q4 **Effort:** a new map under `.scratch/remote-opencode/`; `durable-runners` stays as the research record.
  - Earlier in the conversation: the PWA is hosted as a Cloudflare Worker.
- Fact ([research/namespace-persistent-devbox.md](../research/namespace-persistent-devbox.md)): every Devbox has a maximum duration that Namespace enforces even while connected or task-marked: 4 h on Developer (the pricing page says 3 h), 5 h on Team, 24 h on Business, and support can raise it to 24 h. Reaching it stops the Devbox; it doesn't delete it. Whether stop/start resets the clock is undocumented. Idle stop counts only an open SSH connection, a session created in the last 15 min, or a task marker file under `$NAMESPACE_DEVBOX_TASKS_DIR`; HTTP or tunnel traffic isn't listed. Waking: a `devbox.so` URL wakes a sleeping Devbox (browser Namespace login only); SDK `start()` waits until it's ready; the documented scoped-token permission is `devbox/activate`; no wake latency is documented. Spec `sessions` can launch commands at startup. Namespace has a managed Tailscale integration for Linux Devboxes. No Devbox volume backup or snapshot is documented. Sizes: S is 4 vCPU/8 GB, M 8 vCPU/16 GB.
- Fact ([research/network-path.md](../research/network-path.md)): **Workers VPC** gives a Worker a private binding (`vpc_services`, `env.X.fetch`) to a service behind a Cloudflare Tunnel, with no public hostname. It's in beta and free during the beta, needs `cloudflared` ≥ 2025.7.0 over QUIC (outbound UDP 7844), and its `fetch()` throws when it can't connect; SSE/WebSocket support through it isn't documented. A **public Tunnel hostname behind Access** works with service-token headers (`CF-Access-Client-Id`/`-Secret`) and falls back to HTTP/2 over TCP 7844; a Worker subrequest to a same-zone Access hostname is unverified; a disconnected tunnel returns error 1033. **Tailscale Funnel** is public HTTPS on `*.ts.net` (ports 443/8443/10000, non-configurable bandwidth limits, beta), so OpenCode's password is its only gate. **Tailscale Serve** is tailnet-only, so the phone must be on Tailscale, and it can't wake a stopped Devbox. No source documents a quiet-SSE idle timeout or the time from resume to routable. Earlier `devbox.so` research: browser Namespace login only, and it auto-wakes a sleeping Devbox.
- Grilling round 2 (2026-10-09): Q1–Q12 asked (destination and audience, glossary, credentials, rebuildability, client, push, ADR, network-path prototype, sleep, wake, maximum duration, size). The user stepped back before answering: Namespace's Devbox limits aren't practical for a persistent agent.
- Fact ([research/agent-host-options.md](../research/agent-host-options.md)): host landscape, as summarised under "Why not the others" in the Answer. Sprites: idle means no exec, console, TTY, open TCP connection or Service with an open connection. The Tasks API (`/.sprite/api.sock`, at most 1 h per task, heartbeat) holds a Sprite awake. The private URL admits org members through a browser login or an org token, and `--url-auth public` removes all authentication. Billing is for actual CPU ($0.0385/CPU-hour) and memory ($0.021875/GB-hour), plus storage at $0.50/GB-month awake and $0.02/GB-month asleep.
- Grilling round 3 (2026-10-10, user):
  - **Host:** a Fly Sprite, which the user preferred to a plain VM.
  - **Shape:** shape A (Fly only, stock web app over the private Sprite URL) is the POC; shape B (adds a thin Cloudflare Worker for the PWA, sign-in, proxy and push) is the destination.
  - **One server:** one Sprite with one OpenCode server for every Project.
