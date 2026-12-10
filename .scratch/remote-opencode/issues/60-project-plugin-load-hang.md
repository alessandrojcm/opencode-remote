# Project plugin load hangs under the app's concurrent first requests

Type: task
Status: open
Blocked by: None
Slice: A

## Problem

On 2026-12-06 the OpenCode mobile app connected to `brain-dogfood` through the spike relay and fired about 15 concurrent requests in a second. They booted the routed Location `/projects/remote-opencode` (3.5 s), then at 18:30:04 the Brain logged `loading plugin` for `.opencode/plugins/git-guardian.ts` and never `Git Guardian plugin initialized` (on 2026-12-01 and 12-03, same build, it took about a second). The User's prompt was never admitted: its POST hung inside the Brain while other requests for the Project answered instantly. No child processes ran on the Brain or Sandbox and there were no Task holds. The PWA never produced this request burst.

## Acceptance

- [x] Root cause identified with evidence.
- [x] A regression test plants a stale `credential-refresh` lock and shows OpenCode's `Credential.refresh`, which prompt admission waits on, completes within a bound (`brain/test/flock.test.ts`; see the 2026-12-08 comment).
- [ ] Not done: a regression test that fires the app's connect burst at an unbooted routed Project with a Project plugin, then a prompt. The burst repro never failed locally, and a full emitted-Brain prompt test needs an OAuth integration plugin wired to the fake model.
- [ ] Fix verified against `brain-dogfood` from the mobile app.

## Comments

- 2026-12-07: diagnosis started in a background agent (local reproduction first; live Brain only with approval).
- 2026-12-07: local diagnosis, not reproduced.
  - **Why the prompt hung:** prompt admission and the LLM runner wait for `awaitActivation`, a latch that opens only when the Location's first plugin `activate()` finishes (installed `@opencode/core` 2.4.3 dist: `space-18w5gv51.js:50`, `space-5nnmj2vh.js:146,157-168`, `space-qv38gjap.js:47-57`). `GET /api/agent` doesn't wait for it. So activation never completed.
  - **Candidates after `loading plugin git-guardian`** (`space-3g8pxbqh.js:106`):
    - `sources.read`, which waits on pending plugin-file watches (`@opencode/plugin/dist/source.js:13,37`) and the vm `import()`;
    - any plugin setup that `registry.activate` runs one at a time before git-guardian's: about 60 built-ins, the Brain SDK plugins, `entire.ts`.
  - **Ruled out:**
    - the plugin mirror, which finishes before the log line (`brain/src/plugins/source.ts:111-118`);
    - routed watch start (`brain/src/routing/watcher.ts:45`);
    - router locks;
    - the setups of `entire.ts` and the Brain SDK plugins.
  - **Unconfirmed lead:** all Sandbox file I/O shares one fs-agent RPC connection with no per-call timeout (`brain/src/files/agent.ts:78`). Effect RPC's read loop waits when a request's 16-slot chunk queue is full (`effect/src/rpc/RpcClient.ts:600,1357-1368`), so one stalled watch consumer would block every reply. Effect's 5 s ping should have produced WARNs, though, and the live log had no WARN/ERROR between 18:30:04 and 18:31:47.
  - **Repro attempt:** emitted Brain plus fake-ssh and the fake model, the app's burst, then a prompt, with 0–1 s of added ssh latency, run three times. Every run passed in about 4 s. The harness can't run the real rsync mirror (`pluginMirror: "none"`). An inherited `OPENCODE=1` makes `entire.ts` export its V1 form and fail to load, so tests must unset it. Test kept at [research/60-plugin-burst.test.ts.txt](../research/60-plugin-burst.test.ts.txt).
  - **Next, needs User approval:** add per-plugin debug logs around `Plugin.load`/setup on `brain-dogfood` (or OTLP export) and repeat the app connect. A Node stack dump won't show an async wait.

- 2026-12-07: root cause found on `brain-dogfood`.
  - **The lock:** a stuck OpenCode file lock, `~/.local/state/remote-opencode-dogfood/opencode/locks/50acec21….lock`, which is `Hash.fast("credential-refresh:cred_1796bbaac001Kj6on7W1hmw8NF")`. It held only a `heartbeat` file dated 2026-12-03 18:24 and no `meta.json`, which suggests the Brain died between the two writes in `EffectFlock.tryAcquireLockDir`. Only one Brain process was running.
  - **The effect:** every `Credential.refresh` for that OpenCode login waited the full `EffectFlock` timeout (5 min) and failed with `LockTimeoutError`. That covers the provider-config load during first Project plugin activation, which prompt admission waits on, and `ModelResolver`.
  - **Evidence:** the same pairs of timeouts appear in the log on 12-06 at 18:35:05 and 18:40:05 (the original incident) and on 12-07 at 21:15:36, five minutes after `loading plugin git-guardian` at 21:10:37. Activation finished one second after the timeout.
  - **Fix applied:** at the User's choice, `brain-dogfood` was destroyed and recreated with `dogfood:apply` instead of deleting the lock. The Brain's database, provider logins and sessions were lost. The Worker was redeployed with the new password, and the URL is unchanged.
  - **Still open:** why `EffectFlock`'s stale breaker didn't clear a four-day-old lock. `isStale` should report true from the heartbeat mtime, and the breaker should remove it on the first attempt. Suspect the Brain's `FSUtil` layer (`remove`'s error is ignored, so a failing remove looks like NotAcquired forever); confirm with a local reproduction against the emitted Brain's filesystem layer. The regression test should plant a heartbeat-only stale lock for a credential and assert that a prompt completes within a bound.

- 2026-12-08: why the stale-lock breaker never fired, and the fix.
  - **The `FSUtil` suspicion is refuted.** Locally, stock `EffectFlock` on the Brain's own routed FSUtil (`routedFSUtilLayer`) breaks a four-day-old heartbeat-only lock on the first attempt. `brain/test/flock.test.ts` keeps this as its first case.
  - **Cause: `EffectFlock` compares two different clocks.** `isStale` computes `wall() - mtime(heartbeat)` (installed `@opencode/util` 2.4.3 `dist/effect-flock.js:63-65,96-100`). `wall()` is `performance.timeOrigin + performance.now()`, a monotonic clock. The heartbeat's mtime comes from the real-time clock.
    - A Sprite's warm pause freezes the monotonic clock while real time moves on. Ticket 02 recorded this: same Service PID, `uptime` 55 min after 3 h of wall time.
    - So a long-lived Brain's lock clock falls behind real time by every pause since boot. When that lag exceeds a lock's real age, the lock looks fresh indefinitely and every attempt returns `NotAcquired` until the 5 min `LockTimeoutError`.
    - The acquire runs uninterruptibly (`dist/effect-flock.js:172`, and `Credential`'s `lock` forks it under `uninterruptibleMask`), so callers can't time it out sooner.
  - **Not proven live.** `brain-dogfood` was recreated, so the lag couldn't be measured. One more point: for the lock to look fresh on 12-07, the Brain process must have booted before 12-03 18:24, or booted with a clock that was later stepped forward. That doesn't fit the earlier guess that the Brain died between the two writes. How the heartbeat-only lock came about is still unexplained.
  - **Fix (our layer):** `brain/src/flock.ts` `realtimeFlockReplacement` decorates `EffectFlock.node` (registered in `brain/src/seams.ts`). It shifts the mtimes that `EffectFlock` stats onto its own clock, by `Date.now() - (timeOrigin + performance.now())`, so `isStale` measures a lock's real age. Live locks are unaffected, because their heartbeats are touched every `staleMs / 3`. The bug is upstream (OpenCode's `EffectFlock`) and is worth reporting there: it should compare mtimes with `Date.now()`.
  - **Test:** `brain/test/flock.test.ts` simulates five days of warm pauses by offsetting `performance.now`. It plants a heartbeat-only `credential-refresh:<id>` lock and shows:
    - stock `EffectFlock` times out;
    - the Brain's `EffectFlock` acquires the lock;
    - OpenCode's real `Credential.refresh` (in-memory database) completes in under 5 s;
    - a live lock is still respected.
  - **Not in the test:** a full emitted-Brain prompt test, because it needs an OAuth integration plugin wired to the fake model's provider. The emitted-Brain suites boot with the replacement registered (36 files pass).
  - [research/60-plugin-burst.test.ts.txt](../research/60-plugin-burst.test.ts.txt) is kept as the record of the burst repro that the earlier comment links to.
  - **Still open:** the User's check from the mobile app on `brain-dogfood`.

- 2026-12-09: the fix (`realtimeFlockReplacement`) is deployed. The relay now serves the Sprites 2 `brain-dogfood` built from current `main` (ticket 67), with a fresh database and no provider logins yet. The new Brain runs on Sprites 2, so the fix was checked there, not on the Sprites 1 Brain. Still open: the User's check from the mobile app.
