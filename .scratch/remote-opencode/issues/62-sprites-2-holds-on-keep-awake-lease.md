# Back Brain holds with the Sprites 2 keep-awake lease

Type: task
Status: open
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

- [ ] A contract test runs `TaskHolds` against the lease Layer over an in-memory socket fake. It covers overlapping holds, release of one of two, expiry and Brain-crash expiry.
- [ ] A live check on a Sprites 2 Brain, using in-VM sampling as in ticket 32:
  - a held Brain stays awake past its idle timeout;
  - it sleeps after the last release.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [32](32-brain-plugins-and-task-continuity.md), [41](41-background-job-holds.md).
