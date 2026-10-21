# Implement Brain plugin hosting, Task continuity and crash cleanup

Type: task
Status: resolved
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

- [x] Control RPC works before any Project exists and under Project/global wildcard removals.
- [x] Reload/import/setup failures preserve service; unrelated User plugin removals still apply.
- [ ] Live mid-turn reload/restart keeps active work held without relying on an arbitrary linger.
- [ ] Crash injection proves Service restart and no old/new Sandbox command overlap; document non-exactly-once side-effect limits.
- [x] Hold ownership/release and abandoned-work expiry are tested for multiple concurrent consumers.

## References

[Placement](16-brain-plugin-placement.md), [registration and crash corrections](24-probe-brain-plugin-registration.md). Concrete feature RPC comes in later tickets; optional backup must not become an always-on guarded requirement.

## Implementation

2026-10-21, committed as `b2da968` on `task/32-brain-plugins`, stacked above `task/31-routed-brain`. Details are in [brain/README.md](../../../brain/README.md#brain-plugins-holds-and-crash-cleanup).

- **Hosting.** `brain/src/brain-plugins/`: `BrainPlugins` loads every file in `dist/brain-plugins/` (one `pack` build per plugin), checks `serverVersion` against `BRAIN_HOST_VERSION` and the export shape with Schema, registers new or changed files through `SdkPlugins.register` with `brain.task` first, and gives each setup `BrainHost` (Brain directory, `Session.Service.active`, `TaskHolds`). A refused file never registers; `SIGHUP` reloads (the Service wrapper forwards it). `BRAIN_DIRECTORY` (default `/srv/brain`) is created and booted through the API before `Brain listening` is logged; the boot waits for the guarded plugins to activate there.
- **Guard.** `guardOperations` appends `add <id>` after config operations for each registered guarded ID a remove matched. Only registered IDs are guarded, so `brain.backup` is required only when present; `brain.reset-tool` stays removable. `BRAIN_PLUGIN_GUARD=off` is the escape hatch.
- **Holds.** `TaskHolds` (`brain/src/holds/`) gives each owner its own Sprite Task with a renewable deadline, a one-minute heartbeat (5-minute Task expiry capped at the deadline), brief retries, and expiry of abandoned work. The `SpriteTasks` seam has `layer` (unix socket), `layerMemory` and `layerNone`. `brain.task` holds turns from execution events, reconciles every minute with active Sessions, rebuilds on setup, and releases nothing on unload. `brain.task/holds` (`BrainTaskRpc`, contracts) lists holds.
- **Crash cleanup.** Pid files now record `<pid> <start time>`; `sweepLine` kills earlier boots' sessions (not reused pids) on every configured Sandbox before the Brain listens. `brain/bin/brain-service` is the Service command: it forwards signals and, when the server exits, kills every process carrying its `BRAIN_SERVICE_RUN` (procfs).

### Evidence (local)

`mise exec -- pnpm run verify` is green (217 tests, 3 skipped: the wrapper's two procfs tests on macOS and one existing skip). `brain/test/brain-host.test.ts` runs the emitted Brain with a fake Tasks API and a fake OpenAI-compatible model: control RPC before any Project; guarded plugins survive global `-*` and Project `-brain.*` while `brain.reset-tool`, a global User plugin and OpenCode built-ins are still removed; import, version and setup failures keep the previous version and a good release recovers; a mid-turn `brain.task` reload never deletes the turn's Task; and a SIGKILL during a `shell` tool call is followed by the sweep killing the old command before the turn resumes, with no Task release in between. `task-holds.test.ts` covers concurrent owners, expiry, retries and name collisions. The wrapper's procfs kill path and the sweep's start-time check were run in a Linux container (`node:24-slim --init`).

### Not yet proven (needs real Sprites)

The Service restart on a real Sprite after a crash (ssh ControlMaster plus `sprite proxy` cleared by the wrapper), the real Tasks API holding the Sprite `running` through a mid-turn reload and restart, and the sweep against a real Sandbox's sshd session. Live-run base setup must create `/srv/brain` writable by the Brain user and use `bin/brain-service` as the Service command.

### Known limits

The sweep prevents overlap, not repetition: an interrupted tool call's side effects may already have happened, and the resumed turn may run it again. A Sandbox the boot cannot sweep within a minute is logged and skipped, so its old commands may keep running. Holds other than turns are rebuilt by their own plugins (none exist yet).

## Answer

2026-10-21: resolved at the User's request with the implementation already committed on `task/32-brain-plugins`. Local evidence is recorded above. The two live-Sprite acceptance checks remain unverified, not passed; no additional Sprites were provisioned for closure. This resolves ticket 33's dependency on 32.
