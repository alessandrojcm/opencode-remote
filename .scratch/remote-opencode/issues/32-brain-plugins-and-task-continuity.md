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
- [x] Live mid-turn reload/restart keeps active work held without relying on an arbitrary linger. ([live 2026-11-05](#live-verification-2026-11-05))
- [x] Crash injection proves Service restart and no old/new Sandbox command overlap; document non-exactly-once side-effect limits. ([live 2026-11-05](#live-verification-2026-11-05))
- [x] Hold ownership/release and abandoned-work expiry are tested for multiple concurrent consumers.

## References

[Placement](16-brain-plugin-placement.md), [registration and crash corrections](24-probe-brain-plugin-registration.md). Concrete feature RPC comes in later tickets; optional backup must not become an always-on guarded requirement.

## Implementation

2026-10-21, committed as `b2da968` on `task/32-brain-plugins`, stacked above `task/31-routed-brain`. Details are in [brain/README.md](../../../brain/README.md#brain-plugins-holds-and-crash-cleanup).

- **Hosting.** `brain/src/brain-plugins/`: `BrainPlugins` loads every file in `dist/brain-plugins/` (one `pack` build per plugin), checks `serverVersion` against `BRAIN_HOST_VERSION` and the export shape with Schema, registers new or changed files through `SdkPlugins.register` with `brain.task` first, and gives each setup `BrainHost` (Brain directory, `Session.Service.active`, `TaskHolds`). A refused file never registers; `SIGHUP` reloads (the Service wrapper forwards it). `BRAIN_DIRECTORY` (default `/srv/brain`) is created and booted through the API before `Brain listening` is logged; the boot waits for the guarded plugins to activate there.
- **Guard.** `guardOperations` appends `add <id>` after config operations for each registered guarded ID a remove matched. Only registered IDs are guarded, so `brain.backup` is required only when present; `brain.reset-tool` stays removable. `BRAIN_PLUGIN_GUARD=off` is the escape hatch.
- **Holds.** `TaskHolds` (`brain/src/holds/`) gives each owner its own Sprite Task with a renewable deadline, a one-minute heartbeat (5-minute Task expiry capped at the deadline), brief retries, and expiry of abandoned work. The `SpriteTasks` seam has `layer` (unix socket), `layerMemory` and `layerNone`. `brain.task` holds turns from execution events, reconciles every minute with active Sessions, rebuilds on setup, and releases nothing on unload. `brain.task/holds` (`BrainTaskRpc`, contracts) lists holds.
- **Crash cleanup.** Pid files now record `<pid> <start time>`; `sweepLine` kills earlier boots' sessions (not reused pids) on every configured Sandbox before the Brain listens. `brain/bin/brain-service` is the Service command: it forwards signals and, when the server exits, kills every process carrying its `BRAIN_SERVICE_RUN` (procfs).
  _(Original 2026-10-21 implementation, which killed only its own run's processes. The current
  wrapper kills every process tagged with any `BRAIN_SERVICE_RUN`, both at start and after the
  server exits; see [Live verification 2026-11-05](#live-verification-2026-11-05).)_

### Evidence (local)

`mise exec -- pnpm run verify` is green (217 tests, 3 skipped: the wrapper's two procfs tests on macOS and one existing skip). `brain/test/brain-host.test.ts` runs the emitted Brain with a fake Tasks API and a fake OpenAI-compatible model: control RPC before any Project; guarded plugins survive global `-*` and Project `-brain.*` while `brain.reset-tool`, a global User plugin and OpenCode built-ins are still removed; import, version and setup failures keep the previous version and a good release recovers; a mid-turn `brain.task` reload never deletes the turn's Task; and a SIGKILL during a `shell` tool call is followed by the sweep killing the old command before the turn resumes, with no Task release in between. `task-holds.test.ts` covers concurrent owners, expiry, retries and name collisions. The wrapper's procfs kill path and the sweep's start-time check were run in a Linux container (`node:24-slim --init`).

### Not yet proven (needs real Sprites)

_Historical (2026-10-21), superseded by
[Live verification 2026-11-05](#live-verification-2026-11-05), which proved these checks on real
Sprites. The original text follows unchanged._

The Service restart on a real Sprite after a crash (ssh ControlMaster plus `sprite proxy` cleared by the wrapper), the real Tasks API holding the Sprite `running` through a mid-turn reload and restart, and the sweep against a real Sandbox's sshd session. Live-run base setup must create `/srv/brain` writable by the Brain user and use `bin/brain-service` as the Service command.

### Known limits

The sweep prevents overlap, not repetition: an interrupted tool call's side effects may already have happened, and the resumed turn may run it again. A Sandbox the boot cannot sweep within a minute is logged and skipped, so its old commands may keep running. Holds other than turns are rebuilt by their own plugins (none exist yet).

## Answer

2026-10-21: resolved at the User's request with the implementation already committed on `task/32-brain-plugins`. Local evidence is recorded above. The two live-Sprite acceptance checks remain unverified, not passed; no additional Sprites were provisioned for closure. This resolves ticket 33's dependency on 32.

_Historical: this 2026-10-21 Answer predates the live proof. Both live-Sprite acceptance checks
passed on 2026-11-05; see [Live verification 2026-11-05](#live-verification-2026-11-05). The
ticket stays resolved._

## Live verification 2026-11-05

Both open acceptance items were proved on disposable Sprites, provisioned from `7f5d987`
through the dogfood bootstrap and destroyed afterwards. Turns used the offline fake model.
Evidence, commands and limits are in [live-32-20261105](../research/live-32-20261105.md).

- Run 5 used `brain-live32-20261105-fd0a71` and `sbx-live32-20261105-fd0a71` and passed 33/33
  checks.
- After review, the driver's cleanup was refactored. Run 6 reran that committed driver on fresh
  `brain-live32-20261105-555339` and `sbx-live32-20261105-555339` and also passed 33/33.

Both runs showed:

- **Holds without a linger.** The real Tasks API was sampled every second. Each turn's Task was
  listed, with no VM pause, through four events: a mid-turn `brain.task` reload (`SIGHUP`), a
  `SIGKILL` crash and Service restart, a crash during a Sandbox command, and a graceful
  `services restart`. Each Task was released within 20 ms of its turn ending, and the VM paused
  within about a second when nothing else held it. A loopback model stream without a Task did
  not hold the VM.
- **Crash restart.** `bin/brain-service` cleared the run's ssh clients, the ControlMaster and
  the `sprite proxy` within about 0.5 s, and left the driver's own ssh alive. The Service was
  back in 4–7 s.
- **No overlap.** The boot swept the interrupted command on the real Sandbox sshd
  (`killed: 1`) before the turn resumed. The canary recorded no overlap. The resumed turn ran
  the command again: this is the documented non-exactly-once limit.

One fix was made under this ticket. Run 2 showed that a graceful `services restart` could leave
an older run's `sprite proxy` and ControlMaster running. That blocked the next crash restart
for about 112 s, because the original wrapper killed only its own run's processes. The wrapper
now kills any `BRAIN_SERVICE_RUN` process on start and on exit, and two new procfs tests in
`brain/test/service-wrapper.test.ts` cover this. Those tests fail on the committed wrapper on
Linux and pass with the fix. The opt-in driver is `brain/test/live/task-continuity.ts`.

Because the wrapper now kills every tagged run, its unit tests must not run beside a live Brain.
`brain/test/service-wrapper.test.ts` fails closed, naming the pids, when another readable
process carries `BRAIN_SERVICE_RUN`. On Linux it passed 7/7 on a clean Sandbox. Beside a
stand-in foreign process, every wrapper-launching test refused to run and the stand-in survived.
Run the wrapper tests on a disposable host.

