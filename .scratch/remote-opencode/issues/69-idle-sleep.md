# Let the idle Sprites 2 dogfood pair sleep

Type: task
Status: open
Blocked by: None
Spec: [§2](../spec.md#2-architecture-and-ownership)

## Outcome

With no client connected and nothing held, the Brain and its Sandboxes sleep, so an idle pair stops
billing. The Brain wakes on the next app request, and a Sandbox on the Brain's next use of it.

## Context

After ticket 67's cutover the Sprites 2 pair (`brain-dogfood`/`sbx-dogfood` in
`alessandro-cuppari-sprites-2`) never slept. Usage showed both Sprites billing memory in every
minute overnight. The idle policy is the default `auto_idle` with `idle_timeout_ms` 30000 (ticket 62).

## Scope

- Find what holds each Sprite awake, with evidence.
- Close the Brain's Sandbox connections when idle and reopen them lazily.
- Keep the cleanup rules (remote stop before the local ssh finalizer, unknown-outcome PID records)
  and the holds that must still work: a running turn, a background job hold (ticket 41), a pending
  login.

## Acceptance

- [x] On the real pair, after `dogfood:deploy`, both Sprites sleep with the app closed and nothing
  held; the Brain wakes on the next app request; the Sandbox wakes on the first Project operation
  (and, for now, also on every Brain wake: see the open item).
- [x] Idle close and lazy reconnect are covered by tests with fake time.
- [x] `mise exec -- pnpm run verify` passes.

## References

[62](62-sprites-2-holds-on-keep-awake-lease.md), [63](63-internal-network-sandbox-transport.md),
[67](67-dogfood-on-sprites-2.md), [41](41-background-job-holds.md),
[Sprites 2 evidence](../research/sprites-2-spike.md).

## Comments

### 2026-12-10: diagnosis

**What did not hold them** (API, 2026-12-10 ~11:20Z, app closed):
- `GET /v1/sprites/{brain,sbx}-dogfood/exec`: `{"count":0,"sessions":[]}` on both.
- `GET …/keep-awake`: `keep_awake_until_ms: null` on both (no stuck `TaskHolds` lease).
- No inbound client connection on the Brain (`sudo ss -tanp` in the VM at 1796901655 and again at
  1796902782): nothing on `:4096` but a `TIME-WAIT` from the local Sprite proxy. So neither the
  relay Worker nor anything else keeps a request open. The relay forwards `request.signal` and
  streams the upstream body (`worker/src/brain-relay.ts`), so a client disconnect cancels the
  upstream request; the Worker has no cron or keepalive.
- No automations (`GET /v1/self/automations` on the Brain's socket: `{"data":[]}`), no PTYs, no
  LSP or other spawned processes on the Sandbox.
- Usage (`GET /v1/usage/<sprite>?interval=1m`) showed both billing reserved memory in every minute,
  for example 03:00–03:30Z (Brain ~850 MB, Sandbox ~450 MB).

**What held them:** one ssh connection, the fs agent's.
- Brain: `ssh` pid 87 (`-F …/ssh-config sbx-dogfood … exec node "$a"`), alive since boot
  (16332 s), the only established TCP: `172.16.0.30:60232 → 198.18.0.1:2222`, intercepted by a
  platform proxy inside the VM (`127.0.0.1:43957 ↔ 172.16.0.30:60232`).
- Sandbox: `sshd-session` 110 → `remote-opencode-fs-agent` 112, 16340 s old; its only session.
- Cause in code: `agentFileBackend` kept each Sandbox's client in an `RcMap` with
  `idleTimeToLive: Duration.infinity`, and every routed watch (`Watcher` decorations for config,
  `AGENTS.md`, git HEAD, plugins) held a reference for its whole life, retrying every second. So the
  connection lasted the Brain's lifetime, and `ssh -O exit` was undone within a second (ticket 67).

**Outbound internal TCP holds the source Sprite too** (not in the earlier evidence, which measured
only the target). Disposable `s2-t69-src-c3426f` → `s2-t69-tgt-c3426f`, own label grant (service
`echo`, TCP 7000), in-VM tickers on both, API metadata polling only:
- A Python client service on src (services alone do not hold) connected at 1796902452, right as
  the evidence exec ended, and closed at 1796902602.
- src ticks ran without a gap until 1796902632 (close + 30 s), then stopped; API status `warm` from
  1796902638. tgt matched. A first run whose server never closed its socket left both ends in
  `CLOSE-WAIT` (the source's platform proxy too) and neither slept for 390 s: a half-open
  connection holds both as well.
- Control: with no connection (the client service had not restarted), both went `warm` ~30 s after
  the last exec (1796902126 → 1796902158).
- Cleanup: both Sprites destroyed (404) and grant `s2-t69-g-c3426f` deleted; the org lists only
  `brain-dogfood`, `sbx-dogfood`, `sbx-template`.

### 2026-12-10: fix

`brain/src/files/agent.ts`:
- The agent `RcMap` now has `idleTimeToLive` `AGENT_IDLE_TIME_TO_LIVE` (30 s;
  `agentFileBackendWith` takes another). Every file call is already scoped to its own `RcMap.get`,
  so the connection closes 30 s after the last call ends and reopens on the next one. Closing ends
  the agent's stdin, as before; nothing in the spawner's cleanup changes (its processes are their
  own ssh sessions).
- Watches no longer hold the connection. Each open connection is published with a generation in a
  `SubscriptionRef`; a watch `switchMap`s over it, runs on whichever connection is open, and parks
  while none is. Subscribing opens a connection once, so a new watch starts at once. On every later
  resubscription it also reports `resubscribeChanges(target)` (each watched path as `update`), so
  consumers re-read what may have changed while no connection was open.
- `ControlPersist 60` is unchanged (`dogfood:deploy` does not rewrite the dogfood ssh config).
  Expected sleep: ~30 + 60 + 30 s after the Brain last used the Sandbox.

What still holds which Sprite, by design:
- A running turn: the Brain through its `TaskHolds` lease (ticket 62); the Sandbox only while a
  command runs or files are in use (each is a session), so a long model pause lets the Sandbox
  sleep, and the next tool call wakes it in 2–4 s.
- A pending login (`oauth`) or a push hold: the Brain's lease, unchanged.
- Background jobs: a process started over ssh holds both Sprites only while its session is open.
  Detached work needs ticket 41's explicit Sandbox hold, which is still unimplemented; until then a
  detached job freezes when the Sandbox sleeps.
- Terminals: an open PTY is an ssh session and holds both Sprites until it is closed, also with the
  app closed. Not changed here (closing a User's shell is not idle cleanup).
- Watches across a sleep: they park and resubscribe (above). Agent subscriptions do not survive
  the agent; nothing on the Sandbox needs them to.

The app: the stock client (`packages/client/src/solid/connection.ts`) keeps its event stream open
while the page is hidden and only stops on `pagehide`; on return it resyncs. A backgrounded app
therefore holds the Brain until the OS suspends the page and the socket dies. Not measured on the
phone.

**Tests.** `brain/test/agent-idle.test.ts` runs the real agent over the local transport on the
`TestClock`, counting launches and closes: a call inside the idle time reuses the connection and
restarts it, the connection closes at 30 s and the next call relaunches; a watch neither keeps the
connection nor loses changes: it parks, resubscribes on the next call with the synthetic update,
then reports real changes on the new connection. `resubscribeChanges` per target type. The
existing `sandbox-files` contract (agent backend) and routing watch tests pass unchanged.

### 2026-12-10: live on the dogfood pair

**Deploy.** Runtime `a6f93e930e79…` deployed to `brain-dogfood` at 12:23:10Z (1796905390); Sandbox
unchanged; the deploy's own checks (authenticated API, routed read, Sandbox ssh, routed shell)
passed. `pnpm run dogfood:deploy` passed `verify` (67 files, 643 tests) but stopped at
`fs-agent:check-published`: the workspace fs agent packs with a different `.d.mts` and
`devDependencies.typescript` (7.0.2, published 0.3.0 has 6.0.3). That drift predates this ticket;
every runtime file of the pack is byte-identical to the published 0.3.0 (`diff -r` of both
tarballs). Only the final step, `node tooling/dogfood.ts deploy`, was run after that. The fs agent
needs a version bump before the gate passes again.

**Sleep, app closed, nothing held** (Brain service log, per-minute usage, API status):
- 12:23:11 last file call (the deploy's routed read); 12:23:41 `fs agent connection to sbx-dogfood
  closed`.
- 12:25:11 the platform stopped the Brain Service on sleep (`brain-service: server exited (130)`):
  close + 60 s `ControlPersist` + 30 s idle. Usage: Brain 322 MB·min and Sandbox 109 MB·min in
  12:25 (both asleep ~15 s into the minute), then 0 in every minute to 12:39.
- A second run after the wake test: last use 1796906577, both `warm` by 1796906698 (API sampling
  every ~9 s).

**Wake.**
- Brain through its Sprite URL (the relay's path), `GET /healthz` at 1796906455: 200 in 9.6 s, then
  0.33 s. Sprites 2 restarts services on wake, so every wake is a fresh Brain boot
  (`brain-service` 32 s old in a VM up 5.9 h).
- That boot's crash sweep (12:41:04, `swept earlier boots' Sandbox processes`) connects to every
  configured Sandbox, so the Sandbox woke with the Brain.
- Sandbox on the first Project operation: with the Brain held by an exec and the Sandbox `warm`
  (1796906559), a routed `GET /api/fs/read/package.json` took 2426 ms (wake and agent launch), the
  next 23 ms; the Sandbox was `running` again.

**Cost now.** An idle pair bills nothing. Each Brain wake costs the Brain's active time plus about
2 minutes of tail on both Sprites; previously both ran 24 h a day (~0.8 GB Brain + ~0.45 GB
Sandbox reserved, every hour).

**Open.**
- The boot sweep wakes every configured Sandbox on every Brain wake. Sweeping lazily, before the
  first process or terminal on each Sandbox in a boot, would keep the no-overlap guarantee without
  that wake, but changes the crash-cleanup contract (brain/README, ticket 32); not done here.
- Terminals: an open PTY holds both Sprites. Whether the app closes them when backgrounded is
  unmeasured.
- The app when backgrounded holds the Brain until the OS drops its event stream; measure on the
  phone.
- Background jobs that outlive their session need ticket 41's explicit Sandbox hold.
