# Implement Brain plugin hosting, Task continuity and crash cleanup

Type: task
Status: open
Blocked by: 31
Slice: A
Spec: [§2, §6](../spec.md#2-architecture-and-ownership)

## Outcome

Reliable product plugin registration and shared active-work hold ownership across reload/restart.

## Scope

- Boot `/srv/brain`; register product plugins outside Config repos and expose shared host services needed by feature plugins.
- Append guarded plugin adds after matching config removes, preserving unrelated removals. Keep `brain.reset-tool` removable and backup optional.
- Version-check hot-reload files, keep the previous working implementation on failure, and register `brain.task` first.
- Reconstruct busy state, retain Tasks during unload, coordinate lifecycle/OAuth/push hold owners, and clean up orphaned ssh/earlier-boot commands before resuming work.

## Acceptance

- [ ] Control RPC works before any Project exists and under Project/global wildcard removals.
- [ ] Reload/import/setup failures preserve service; unrelated User plugin removals still apply.
- [ ] Live mid-turn reload/restart keeps active work held without relying on an arbitrary linger.
- [ ] Crash injection proves Service restart and no old/new Sandbox command overlap; document non-exactly-once side-effect limits.
- [ ] Hold ownership/release and abandoned-work expiry are tested for multiple concurrent consumers.

## References

[Placement](16-brain-plugin-placement.md), [registration and crash corrections](24-probe-brain-plugin-registration.md). Concrete feature RPC comes in later tickets; optional backup must not become an always-on guarded requirement.
