# Back Brain holds with the Sprites 2 keep-awake lease

Type: task
Status: resolved
Blocked by: None
Spec: [§2](../spec.md#2-architecture-and-ownership)

## Outcome

On a Sprites 2 Brain, `TaskHolds` keeps the Brain awake while any hold is live and lets it sleep when none are, with no Tasks API.

## Context

[Ticket 61](61-sprites-2-spike.md) found that Sprites 2 has no Tasks API: `/.sprite/api.sock` answers 404 to every `/v1/tasks` route. Fly doesn't document the removal, and neither the beta's limits nor its "Not available" list mentions it. Sprites 2 has one keep-awake lease per Sprite instead:
- In the VM: `GET/POST/DELETE /v1/self/keep-awake` on the socket. It needs no token, and `POST` takes `duration_ms` or `until_ms`.
- Leases last at most 1 h, and each write replaces the last.

`TaskHolds` (`brain/src/holds/task-holds.ts`) already keeps every hold in memory and heartbeats it. Only its backend, `SpriteTasks` (`brain/src/holds/sprite-tasks.ts`), mirrors one Sprite Task per owner. See [the evidence](../research/sprites-2-spike.md#2-task-holds).

## Scope

- Add a keep-awake Layer for the hold backend.
  - On every acquire, heartbeat and release, set the lease to `min(taskExpiry, furthest live deadline - now)`.
  - Release the lease when no holds remain.
  - Keep the current crash bound: if the Brain dies, its hold frees the Sprite within one `taskExpiry`.
- Choose the Layer from config, as `SpriteTasks.layer`/`layerNone` are chosen now. Keep the Sprites 1 Layer until the dogfood Brain moves ([67](67-dogfood-on-sprites-2.md)).
- Reshape the backend interface around "hold until" rather than named tasks, if that's cleaner.
  - `TaskHolds.holds` already answers "who holds the Brain" from memory, so nothing needs the Sprite-side list.
  - Rename the `SpriteTasks` and `taskName` vocabulary where it no longer fits.
- Decide the Brain's idle policy: the default 30 s `idle_timeout_ms` plus holds, or a longer timeout. Record it in `brain/README.md`.

## Acceptance

- [x] A contract test runs `TaskHolds` against the lease Layer over an in-memory socket fake. It covers overlapping holds, release of one of two, expiry and Brain-crash expiry.
- [x] A live check on a Sprites 2 Brain, using in-VM sampling as in ticket 32:
  - a held Brain stays awake past its idle timeout;
  - it sleeps after the last release.
- [x] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [32](32-brain-plugins-and-task-continuity.md), [41](41-background-job-holds.md).

## Comments

### 2026-12-08: implemented and verified live

**Design.** The backend seam is now `SpriteHolds` (`brain/src/holds/sprite-holds.ts`, renamed from `SpriteTasks`): `hold(name, expire)`, `release(name)`, `list`, failing with `SpriteHoldError`. `TaskHolds` is unchanged apart from the vocabulary (`taskName` → `holdName`). Layers:
- `layerTasks(socket)`: Sprites 1, one Task per name (the old `layer`), and still the default.
- `layerKeepAwake(socket)`: Sprites 2. The names and their ends stay in the Layer. Each hold or release serializes on a semaphore and `POST`s `/v1/self/keep-awake {duration_ms}` up to the furthest live end, capped at 1 h. The last release `DELETE`s the lease. `TaskHolds` refreshes each hold to `min(taskExpiry, deadline - now)`, so the lease is `min(taskExpiry, furthest live deadline - now)` as of each hold's last refresh. A dead Brain's lease therefore lapses within one `taskExpiry` (5 min). `layerKeepAwakeClient` is the same Layer over any `HttpClient`.
- `layerMemory` and `layerNone`, as before.
- `BRAIN_SPRITE_HOLDS=tasks|keep-awake` selects the Layer (`SpriteHolds.layerFor`); `tasks` stays the default until [67](67-dogfood-on-sprites-2.md) moves the dogfood Brain.

**Idle policy**, recorded in `brain/README.md`: keep the default `auto_idle` with its 30 s `idle_timeout_ms`, plus holds. Client connections already keep the Brain awake, holds cover longer work, and a longer timeout would only bill idle time. Because the lease is per Sprite and the last write wins, nothing else on the Brain may write `keep-awake`.

**Tests.** `brain/test/keep-awake-holds.test.ts` runs `TaskHolds` over `layerKeepAwakeClient` and an in-memory socket fake (`brain/test/fake-keep-awake.ts`, on the Effect `TestClock`). It covers:
- overlapping holds, capped at the 5-minute task expiry;
- releasing one of two, which leaves the other's end, and the last release, which sends a `DELETE`;
- heartbeat renewal up to a deadline;
- an unrenewed hold's expiry, which deletes the lease;
- a Brain killed while holding, whose lease is still live 4 min after its last renewal and gone at 5 min.

The keep-awake Layer also joins the `sprite-holds.test.ts` contract suite. `server.test.ts` covers the config switch. `mise exec -- pnpm run verify` passed: 63 files, 566 tests.

**Live check** (Sprites 2 org, disposable `s2-t62-88ae7c`, default idle policy `auto_idle: true`, `idle_timeout_ms: 30000`).
- Setup:
  - The real `TaskHolds` + `SpriteHolds.layerKeepAwake` was bundled with esbuild and run as a Sprite service, since services don't hold a Sprite awake.
  - An in-VM ticker service (`sprite-env services create ticker -- /bin/sh -c 'while :; do date +%s >> ~/tick.log; sleep 1; done'`) recorded the time every second.
  - Nothing outside touched the Sprite during the run; it was only polled through API metadata `GET`s.
- Driver log, quoted below. Releasing `b` kept the lease at `a`'s end, and releasing `a` deleted it.
  ```
  1796739497 held a+b   keep_awake_until_ms=1796739677673
  1796739557 released b keep_awake_until_ms=1796739677665
  1796739617 released a keep_awake_until_ms=null
  ```
- Ticks: continuous from `1796739493` to `1796739647` (154 s, no gap over 2 s). That is about 145 s past the setup exec's end, against a 30 s idle timeout. Then there is one gap, `1796739647 -> 1796739838` (191 s), which ends when the evidence-reading exec woke the Sprite.
  - The last tick came 30 s after the last release; Sprite status changed from `running` to `warm` between t+138 s and t+153 s.
- Control: an earlier run on `s2-t62-ea56cb` whose driver failed to start (a bundling error) took no hold. Its ticks stopped about 30 s after setup, at `1796739132`, followed by a gap of 310 s.
- Cleanup: all disposable Sprites (`s2-t62-06eb83` probe, `s2-t62-ea56cb`, `s2-t62-880338` aborted on a bundle error, `s2-t62-88ae7c`) were destroyed, and each now answers 404. No Sprites 1 resource was touched.
