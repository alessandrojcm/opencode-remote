# Build the embedded Brain and coherent per-Project routing

Type: task
Status: resolved
Blocked by: 30
Slice: A
Spec: [§2, §10 A](../spec.md#2-architecture-and-ownership)

## Outcome

A product Brain runtime whose Project operations reach the correct Sandbox, with no mounted or copied Working copy on the Brain.

## Scope

- Embed the pinned unforked OpenCode routes on Node; initialise plugin runtime, authentication and restart continuity (User runtime decision, 2026-10-18).
- Route spawns (including git path flags), filesystem/tool operations, Environment, watchers, Pty, snapshot and worktree paths per Project.
- Provide the explicit Sandbox API and stock-OpenCode local package implementation; mirror only plugin-loading directories and warn about unsupported direct host I/O.
- Use provisioned test Sandboxes/route fixtures until product Project creation is available; do not add a competing lifecycle implementation.

## Acceptance

- [x] Two Projects, including worktrees, cannot route files/processes/snapshots into each other or onto the Brain.
- [x] Shell edits are immediately visible to files, diffs and snapshots; per-step revert works coherently.
- [x] Git discovery/identity, `AGENTS.md`, config/plugin reload and Pty work remotely at the selected pin.
- [x] Sandbox API tests pass remotely and locally; direct host I/O produces the documented warning/failure rather than a silent Working copy mirror.
- [x] Record the internal-node upgrade audit and run routed integration tests, not just mocked routing tests.

## References

[ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), [seams spike](22-path-routed-host-seams.md), [Sandbox API](23-explicit-sandbox-api-for-plugins.md).

## Implementation

2026-10-19, on `task/31-routed-brain`, stacked above ticket 30's `task/30-sprites-rpc`. Uncommitted at the User's request.

- `brain/` now boots embedded OpenCode 2.0.32 on Node (`src/server.ts`): `createRoutes` with the routed replacements, Node HTTP, password-only access except `/healthz`, restart continuity, and a Node plugin resolve hook (`src/plugins/runtime.ts`) standing in for the Bun-only `ensurePluginRuntime()`.
- Routed seams ported from tickets 22–24 onto 2.0.32 and Node: spawner (boot-tagged pid files), FSUtil, Environment, watcher, Pty and the new `PersistentPty`, plugin mirror and guard (TypeScript AST scan). New: per-Project snapshot/worktree data routes learned from `Project.resolve` and persisted across restarts, failing loudly if two Sandboxes resolve to one Project ID.
- Every Sandbox file operation goes through one interface, `SandboxFiles` (`brain/src/files/sandbox-files.ts`), provided per Sandbox by a swappable `SandboxFileBackend` layer. The production backend is a bundled Effect RPC agent run over the Sandbox's transport; a local-disk backend serves the same contract. A shared contract test runs against each.
- New workspace `sandbox/` (`@remote-opencode/sandbox`, local implementation) with a shared behaviour contract that the Brain also runs through its routed backend.
- Routes come from a provisioned `BRAIN_ROUTES` JSON file until ticket 37 owns Project records. Brain README records the 2.0.32 internals audit.
- Reworked under [ticket 50](50-effect-architecture-conformance.md) to follow the Effect architecture rules. Every seam is a `Context.Service` with swappable Layers and one contract suite: `SandboxRouter` + `ProjectRouteStore`, the capability-shaped `SandboxTransport` (`run`/`terminal`/`pull`; ssh and local Layers), the spawners, `PluginMirror` (`layer`/`layerNoop`), `PluginGuard` and `SandboxFiles`. `sharedDisk` is now a top-level `"pluginMirror": "none"` in the routes file, which selects `PluginMirror.layerNoop` at the composition root. The `/healthz` handler is an `HttpRouter` route in `server.ts`, and settings are read through `Config`.

### Evidence so far (local)

`mise exec -- pnpm run verify` was green at 99 tests in 16 files before the Effect rules landed. After ticket 50, everything passes (157 tests in 20 files) except `lint:effect`, which still flags `worker/src/index.ts` (handed to ticket 33). `brain/test/brain.test.ts` runs the emitted Brain against two git Projects behind a recording fake `ssh`: identity, shell coherence with `fs.read`/`vcs.diff`, Project plugins using the routed Sandbox module plus the guard warning, default-directory worktrees and persisted Project routes, and no call for one Project reaching the other's Sandbox.

### Not yet proven (needs real Sprites) — superseded by the live run under Answer below

No-copy canary and physical isolation; per-step snapshot + revert of a shell edit in a model turn; `AGENTS.md`/config/plugin hot reload over the real watcher; Pty attach; the Sandbox contract remotely; and whether GNU rsync on a real Brain avoids the reload loop openrsync caused when mirroring a directory onto itself (worked around locally with `"pluginMirror": "none"`). Crash sweep of earlier boots' pid files stays with ticket 32.

## Answer

2026-10-20: resolved with a live run on real Sprites (`sbx-31-brain` as the Brain, `sbx-31-a`/`sbx-31-b` as Sandboxes with key-only sshd on 127.0.0.1:2222 reached through `sprite proxy`; all three destroyed afterwards). The emitted Brain ran as a Sprite Service on Node 26.12, using the default `copy` plugin mirror and GNU rsync 3.4.1. One clean run after the fixes below:

- **Isolation and the no-copy canary (27/27 probe checks):** shell, git (`rev-parse`, `remote get-url`), `fs.read`, `vcs.diff`, Project plugins and default-directory worktrees for Project a ran on sbx-31-a, and for b on sbx-31-b. Each Sandbox has nothing of the other's Project and no foreign worktree. Under `/projects`, the Brain holds only the `.opencode/` plugin mirrors (5 files) and no Working copy file. It has no snapshot store and no worktree file beyond `.opencode` mirrors. Learned Project routes persisted.
- **Coherence and per-step revert:** a model turn (`opencode/big-pickle`) made two shell edits in separate steps. Each step recorded its own snapshot (`bd53…→90ea…`, `90ea…→07c7…`, `README.md`), and the snapshot store exists only on sbx-31-a. The revert sequence matched stock 2.0.32 semantics on the Sandbox disk, and `fs.read` and `vcs.diff` agreed after each step:
  - Staging after step one undid step two only.
  - Clear restored it.
  - Staging at the user message undid both steps.
  - Staging after step one again, then committing, kept the revert. (`SessionRevert.plan` undoes assistant messages strictly after the boundary.)
- **Remote reload and Pty:**
  - `AGENTS.md`: the model answered `a-one`. After a Sandbox-side edit it answered `a-two`.
  - Project config: `opencode.jsonc` edited on the Sandbox reloaded.
  - Plugins: a plugin edited on the Sandbox hot-reloaded through the real watcher with no API call. Plugin loading stopped after each reload, so there was no rsync reload loop with GNU rsync on separate disks.
  - Guard: it warned about `direct.ts`, including in the worktree copies.
  - Pty: `POST /api/pty` plus the connect-token WebSocket attached `ssh -tt sbx-31-a` in the Project directory.
- **Sandbox API remotely:** `pnpm --filter @remote-opencode/brain test:live` with `BRAIN_LIVE_SANDBOX=sbx-31-a` and then `sbx-31-b` ran the shared `@remote-opencode/sandbox` contract through the routed module, the agent file backend and the ssh transport. It passed 8/8 on each.
- **Restart continuity:** after `sprite-env services restart`, the Session and its 4 messages were still there (`<data>/opencode/opencode.db`), and routing still worked.

Fixed under this ticket:

- The fs-agent lookup works when the Brain runs from source (handoff above).
- **Sessions were in memory.** `createRoutes` without `database.path` falls back to `:memory:`, so every restart lost every Session. The Brain now passes `database: { path: "opencode.db" }`, as `opencode serve` does (`brain/test/brain.test.ts` restart test).
- **A killed Sandbox process reported 255.** OpenSSH exits 255 when the remote command dies by a signal, so aborts read as failures instead of 143. The Sandbox spawner now reports the stock `KilledBySignal` failure after its own kill, and tolerates the local client already being gone (OpenSSH-like transport test in `brain/test/spawner.test.ts`).
- `sandbox/test/contract.ts` now takes an optional fixture disk, so the same contract runs against a remote Sandbox (`brain/test/live/`, opt-in).

Noticed, left alone:

- The Sprite image's `~/.bashrc` runs `bind` unconditionally, so every non-interactive login shell on a Sandbox prints two `bind: warning` lines into command output. The live run guarded them with `[[ $- == *i* ]]`. Sandbox base setup (ticket 37 / Blueprints) should do the same.
- The pid-file crash sweep stays with ticket 32.

## Comments

- 2026-10-19: The Effect architecture rules (`docs/agents/effect-architecture.md`, `pnpm run lint:effect` in `typecheck`) report 75 findings in this ticket's uncommitted `brain/src`, and `verify` is red until they are fixed. The fixes and the seam redesign (a capability-shaped `SandboxTransport`, Layers instead of `sharedDisk`, tests that provide Layers) are handed off to [ticket 50](50-effect-architecture-conformance.md). Resolve this ticket only after its Brain part lands.
- 2026-10-20 (handoff, fix under this ticket): **The fs agent bundle lookup fails when the Brain runs from source.**
  - **Bug.** `findAgentBundle` (`brain/src/files/agent.ts`) resolves its candidates against `from`, which defaults to `import.meta.url`. In the emitted server that is `brain/dist/index.mjs`, so `./fs-agent.mjs` is found. Run from source (`pnpm --filter @remote-opencode/brain dev`, i.e. `node --watch src/index.ts`), `startBrain` calls `findAgentBundle()` from `src/files/agent.ts`, so the candidates become `brain/src/files/fs-agent.mjs` and `brain/src/dist/fs-agent.mjs`. Neither exists, and boot should fail with `AgentBundleMissing`; the path math is verified, the dev boot itself was not run. Tests don't see this because `brain/test/files.ts` passes `src/index.ts` as `from`, which makes `../dist/` land on `brain/dist/`.
  - **Fix.** Make the source-mode fallback independent of the caller. Keep `./fs-agent.mjs` beside the running module for the emitted server, and resolve the fallback from `agent.ts`'s own location to the package's `dist` (`new URL("../../dist/fs-agent.mjs", import.meta.url)`). Then drop the `from` parameter, or keep it only if a test still needs it, and remove the `src/index.ts` workaround in `brain/test/files.ts`. Update the doc comment ("beside the emitted server, or in dist when running source") so it stays true.
  - **Out of scope.** Ticket 53 replaces the whole lookup and upload with a Sandbox-side install of a published package. Don't start that here. This fix only keeps `pnpm dev` working until then.
  - **Verify.** Run `mise exec -- pnpm --filter @remote-opencode/brain build`, then `mise exec -- pnpm --filter @remote-opencode/brain test`. Then boot from source: `node src/index.ts` with the usual Brain env (password, `BRAIN_ROUTES` routes file; see `brain/src/config.ts` and `brain/README.md`). It must get past `findAgentBundle` and log `Brain listening at …`. Finish with `mise exec -- pnpm run verify`.
  - **Done 2026-10-20.** `findAgentBundle()` takes no argument; it tries `./fs-agent.mjs` and `../../dist/fs-agent.mjs`, both relative to its own `import.meta.url`, and `brain/test/files.ts` no longer passes `src/index.ts`. Brain build and tests passed (106). A source boot (`node src/index.ts` with isolated XDG dirs, `BRAIN_PASSWORD`, `PORT=0` and a one-route `BRAIN_ROUTES`) logged `Brain listening at http://127.0.0.1:…/`. `pnpm run verify` passed: 175 tests, 1 skipped, `lint:effect` clean. If you override `XDG_CONFIG_HOME`, run `node` directly through `$(mise which node)`; under `mise exec`, mise looks in the new config dir for its trust store and rejects `mise.toml`.
