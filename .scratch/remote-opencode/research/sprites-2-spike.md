# Sprites 2 spike: evidence

**As of 2026-12-08.** Live probes for [ticket 61](../issues/61-sprites-2-spike.md) in the User's Sprites 2 beta organization (`alessandro-cuppari-sprites-2`, region `iad`). Every probe Sprite (`s2spike-*`), service grant and minted child token was destroyed or revoked at the end; the organization is empty. The throwaway probe scripts were deleted after the spike; this file is the record. Timings are single runs from the User's Mac or from a Brain-shaped Sprite, not benchmarks.

## Answer

**Move to Sprites 2.** Our own sshd, reached over the internal network, replaces `sprite proxy`. Scoped child tokens replace the broad token on the Brain and on the Worker. Template forks give fast Sandbox setup. One redesign is needed: **the Tasks API is gone**, and a single keep-awake lease per Sprite replaces it.

## Probe results

### 1. Clients

- **`@fly/sprites` 0.2.5 works against a Sprites 2 org without changes**, and without the `Sprites-Api-Beta` header, which a Sprites 2 org doesn't require. Verified: getSprite, listSprites, WebSocket `execFile` (stdout, stderr and exit code 3 intact), `spawn` with stdin, listSessions, `filesystem().writeFile`.
- `filesystem().readFile` fails with 502: Sprites 2 has no `fs/read`.
- **The repo's existing live smoke passes unchanged** with `SPRITE_TOKEN` set to the Sprites 2 token: `LIVE_SMOKE_NODE=passed`, `LIVE_SMOKE_WORKER=passed` (workerd fetch-upgrade `SpriteExec`), cleanup destroyed. The non-TTY WebSocket framing (bytes 0–4) and the Sprites 1 binary `POST /exec?cmd=` form are both kept.
- **Hey API (`@hey-api/openapi-ts` 0.99.0)** generates 83 operations from `openapi.json?version=beta-2026-12-01`, and they pass `tsc --strict`. Config: `importFileExtension: ".ts"` (Node type stripping). TypeScript must be 6.x: on 7.0.2 the generator crashes with `ts.SyntaxKind` undefined.
- **Gaps in the published spec:**
  - (a) `POST /v1/sprites/{name}/exec` declares only an `application/octet-stream` body, so the generated `execCommand` sends the wrong content. Override `bodySerializer: JSON.stringify` and `Content-Type: application/json` per call.
  - (b) `/v1/clusters/{cluster}/service-grants` works (we created a grant through it) but isn't in the spec.
  - (c) The spec says `keep-awake` needs a full-access token, but a child token with `start`/`stop` was accepted.

### 2. Task holds

- **The Tasks API is gone.** `/.sprite/api.sock` answers 404 to `GET/PUT /v1/tasks[/{name}]` and to every variant tried. The guest binary (`/.fly/bin/guest-init`) has no task routes.
- The socket serves `/v1/self/keep-awake`, `/v1/self/stop`, `/v1/self/automations`, mailbox, gateway and token attenuation.
- **One lease per Sprite, last write wins:** a 2 m lease followed by a 30 s lease left 30 s. The maximum is 1 h (`max_keep_awake_ms: 3600000`).
- A Sprite can hold itself through the socket (`sprite-env keep-awake --for`) with **no token**.
- Also holding a Sprite awake (docs, and probes 4 and 7): a running exec or SSH session; an open HTTP request, WebSocket or TCP connection to its URL or a service. Background processes and services don't.
- Consequence: `brain/src/holds/sprite-tasks.ts` must merge `TaskHolds` into one lease. Set the lease to the furthest expiry, capped at 1 h, and renew it before it ends. `auto_idle: false` or `idle_timeout_ms` (up to 24 h) are alternatives for the Brain.

### 3. Native SSH (`NAME--default--ORG@sprites.dev`)

- **Headless authentication works.** Mint a child token with `ssh_key` set to the Brain's public key (here `read,exec,fs,console` on one Sprite). Self-sign: `ssh-keygen -s key -I sprites -n <org> -O extension:token@sprites.dev=<token> key.pub`. Connect with `IdentitiesOnly yes` and `CertificateFile`. No browser approval is needed.
- An unapproved plain key, or a certificate whose token is missing, gets `first-time key: run "ssh <org>@sprites.test" once` and exits 77. The `.test` host in that message is Fly's typo.
- Gotcha: `PUT fs/write` creates files as root, so `chown` before reading them as `sprite`.
- **Semantics:**
  - **Exit codes are real**: `exit 7` → 7, self SIGTERM → 143, SIGKILL → 137. A remotely killed command's client sees 143.
  - Only connection failures give 255. **This removes the 255 ambiguity** recorded in brain/README.
  - Killing the local client ends the remote command.
  - Fresh connection ~90 ms; over a ControlMaster ~26 ms.
  - 20 MB stdin and 50 MB stdout are fine (50 MB in 1.8 s). rsync pull of 200 files took 281 ms. A 75 s command was fine.
- **Limit:** **16 concurrent SSH sessions per Sprite**, with or without a master. Further sessions fail with `SSH exec failed: concurrency_limited`.
  - The cap is separate from API exec: with 16 SSH sessions busy, 20 concurrent API execs all succeeded.
  - The documented 32-exec limit didn't bind.
  - Untested: whether the cap is per key or token.
- **An idle native-SSH master doesn't hold or wake the target.** Only a running session does. The in-VM ticker slept through a 100 s idle master.

### 4. Internal network to our own sshd

- **Setup:**
  - sshd with the same key-only config as `tooling/dogfood/setup-sshd.sh`, but `ListenAddress 0.0.0.0`.
  - Registered as a TCP service: `sprite-env service register sshd --port 2222 --protocol tcp --restart always -- …`, exposure `internal`.
  - A grant: cluster-scoped `source_ref`/`target_ref`, or org-scoped by labels (`s2-brain` → `s2-sandbox`, service `sshd`), both verified.
  - The Brain connects to `sshd--<sandbox>.sprite.internal:2222`. **No `sprite proxy`, no ProxyCommand, no Sprites token on the transport path.**
  - An ungranted service on the same Sandbox gets a connection reset. `sprite-env discover` lists what a Sprite may reach.
- **Semantics:** these match today's transport.
  - Plain OpenSSH, so a remote signal gives client 255, and remote commands survive a killed client (the existing PID-record cleanup still applies).
  - Fresh connection ~140 ms; over a master ~18 ms. 50 MB stdout in 0.6 s. rsync 306 ms. A 75 s command was fine.
  - No platform session cap: sessions are limited only by sshd `MaxSessions` (default 10 per connection; raise it).
  - **All connections arrive from one proxy address (198.18.0.1), so keep `PerSourcePenalties no`.**
- **Wake and hold (in-VM ticker on the Sandbox, gaps = sleep):**
  - An **idle open connection holds the Sandbox awake** (100 s with no gap).
  - After it closes, the Sandbox sleeps ~30 s later.
  - A connection to a sleeping Sandbox wakes it: 2.3 s after idle sleep; cold 2.9–3.7 s; warm 1.9 s.
  - Native SSH, for comparison: cold 2.6 s, warm 1.5 s.
  - Design consequence: the Brain's ControlMaster lifetime now decides when a Sandbox may sleep.
  - **Added 2026-12-10 (ticket 69): the connection holds the source too.** Outbound internal TCP
    runs through a platform proxy inside the source VM, and an open (or half-closed) connection
    keeps the source awake until ~30 s after it fully closes. A Sprite's services are also stopped
    when it sleeps and restarted on wake.

### 5. Scoped tokens

- **Brain-shaped child token:** `ttl`, `name_prefix: "s2spike-sbx-"`, `max_sprites: 3`, actions `read,create,exec,fs,start,stop,services,update` and no `destroy`. Results:
  - `GET /sprites` is filtered (an empty list before creating any).
  - Creating with the wrong prefix → 403 `sprite_name_prefix`. Exec on a Sprite outside the prefix → 403.
  - Creating `s2spike-sbx-1` and exec in it worked. Keep-awake on it worked.
  - `DELETE` → 403 `sprite_action_not_allowed (:destroy)`.
- **`GET /v1/tokens/self` returns `sprites_created`** (0 → 1 after one create). This is the authoritative per-token creation count that [sprites/README.md#token-accounting](../../../sprites/README.md#token-accounting) was waiting for.
- **Relay-shaped child token** (`{"s2spike-a": ["proxy"]}`):
  - Opens the Brain's private URL (200), and is 401 on another Sprite's URL.
  - Refused for exec (403).
  - `GET /sprites` returned 200 with an empty list. The Worker would no longer need an org token.
- Revocation (`POST /v1/tokens/revoke`, body `{"token": …}`) → 204; the revoked token then gets 401.

### 6. Sandbox setup

- Default image: no `bind` lines in `~/.bashrc` or `/etc/bash.bashrc`, so the bashrc guard is unnecessary. Ubuntu, user `sprite`. Has rsync, git and mise-managed node 26; no sshd (apt install worked).
- **Template fork:** checkpoint in 0.7 s, fork in 1.2 s. The fork came up with the template's sshd service running and its config present.
  - Fork body field is `id` (not `checkpoint_id`), plus `new_sprite_name`.
  - **Forks share the template's sshd host key**, so regenerate it at first boot.
  - Grants aren't copied by a single-Sprite fork; use label grants.
- **Custom image:** `node:24-bookworm-slim` took 14.6 s on the first pull and 3.5 s cached. It runs as the image's default user (root). The `/.sprite/bin` tools are still injected.

### 7. Relay wake path

- Private Sprite URL: no auth → 302 to sign-in. With an org token or the proxy-only child token → 200.
- Sprites strips `Authorization` before the app; it adds `x-sprite-org-id`, `x-sprite-cluster-id`, `x-sprite-id` and `x-sprite-ref`. OpenCode's `auth_token` query parameter still reaches the app.
- Wake through the URL (TTFB, including the service restart): warm 2.1–2.5 s, cold 3.2–3.7 s.
- **An open SSE stream held the Sprite awake** for 100 s with no ticker gap. It slept ~40 s after the stream closed.
- ADR 0005's relay shape holds unchanged; only the credential narrows.

## Not verified

- Whether the 16-session native SSH cap is per key, per token or per Sprite.
- GitHub Connector Git transport (ticket 36's blocker). The Sprites 2 org starts with no connectors, and this spike didn't test the gateway.
- Latency from the User's location to `iad` (all timings above were taken from the Mac or within Fly).
- The Worker actually relaying to a Sprites 2 Brain. Probe 7 used curl; the Worker wasn't repointed.
- Brain-scale behaviour: OpenCode's real process and watch fan-out over the internal-network transport, and lease renewal under real turns.
- A fresh worktree install: `pnpm --filter @remote-opencode/sprites build` fails there with TS2883 (`SpritesError` inferred type names `YieldableError`), while the main checkout builds. It's an install-layout difference, not diagnosed.

## Follow-ups if moving

1. **Holds:** rewrite `SpriteTasks` over `/v1/self/keep-awake` (merge holds into one renewed lease ≤ 1 h). Decide the Brain's idle policy (`auto_idle`/`idle_timeout_ms`), and whether Sandbox holds become "keep a connection open" plus API keep-awake.
2. **Transport:** an internal-network `SandboxTransports` Layer per [54](../issues/54-swappable-sandbox-provider.md): sshd as a TCP service, label grants, `MaxSessions` raised, `PerSourcePenalties no`, ControlPersist tuned to the Sandbox sleep policy. Remove `sprite proxy` and `/.sprite/bin`-specific ProxyCommand config.
3. **Tokens:** a Brain child token (prefix, `max_sprites`, no `destroy`) and a relay proxy-only token. Token accounting can read `sprites_created`. Root token stays off the Brain; decide where the minting root lives (Worker secret or the User's machine).
4. **Client:** keep `@fly/sprites` 0.2.5 for exec, and generate a Hey API client (TypeScript 6, `.ts` extensions, exec-body override) for tokens, grants, services, keep-awake and fork. Replace any `fs/read` use.
5. **Blueprints:** Sandbox templates as checkpoints forked per Project (regenerate host keys), or a published image.
6. **Dogfood migration:** new Brain and Sandbox in the Sprites 2 org; repoint the relay Worker; provider auth via the existing explicit export/import.
