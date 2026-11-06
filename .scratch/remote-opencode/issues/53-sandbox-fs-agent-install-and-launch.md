# Install and launch the pinned fs agent through `SandboxFsAgent`

Type: task
Status: resolved
Blocked by: 52
Slice: A
Spec: [§4](../spec.md#4-projects-and-sandbox-lifecycle)

## Outcome

One `SandboxFsAgent` service installs and launches the pinned fs agent on a Sandbox, and the Brain no longer uploads the agent.

## Decision (User, 2026-10-20, after a design-it-twice review of `brain/src/files/agent.ts`)

- Sandboxes pull the fs agent package that ticket 52 publishes. Base setup installs it, and every launch installs it if it's missing. The Brain never uploads it.
- **The install identity is the exact npm version.** Published npm versions never change, so a fix to the agent ships as a new version even when the messages stay the same. The protocol version is only a startup compatibility check.
- Rejected:
  - **Uploading on every connect** (the current approach). It needs a brittle lookup for the bundle relative to `import.meta.url`.
  - **Pushing only when the agent is missing.** The agent's stdin carries RPC, which forces an exit-code handshake plus a separate upload.
  - **Putting the version in the Sandbox's name.** Sandboxes outlive versions, and the name is routing identity.
  - **Keying installs by protocol version alone.** Agent fixes would never ship.
- **Consequences.** Sandboxes need `npm` and access to the registry. The package must be published before a Brain that pins it is released. Old versions pile up on long-lived Sandboxes; cleaning them up is deferred.

## Scope

Interface, as agreed in design review:

```ts
class SandboxFsAgent extends Context.Service<SandboxFsAgent, {
  /** Base setup and Reset. Idempotent, atomic, safe alongside launch. */
  install(sandbox: string): Effect<void, FsAgentInstallError>;
  /** Install if missing, exec, confirm the agent's protocol version, then hand back its stdio. */
  launch(sandbox: string, options: { stdin: Stream<Uint8Array> }):
    Effect<ChildProcessHandle, FsAgentInstallError | FsAgentLaunchError, Scope>;
}>() {
  /** `pkg`: the registry name@version in production, an `npm pack` tarball in tests and dev. */
  static layer(pkg: FsAgentPackage): Layer<SandboxFsAgent, never, SandboxTransports>;
}
```

- `launch` is one shell line on the Sandbox: install into `~/.local/lib/remote-opencode/fs-agent/<version>/` if missing, then `exec node`. Install failures exit with a reserved code before `exec`, so they map to `FsAgentInstallError`.
- Installs go to a temporary directory and are renamed into place. Two installers racing on the same version must both finish with a complete install. Plain `mv` into an existing directory nests it inside, so check what the rename actually did.
- `launch` waits for the agent's startup report before the RPC client sees the stream. A protocol mismatch, or an exit before the report, is a `FsAgentLaunchError`; neither may become a retried `SocketOpenError`.
- `agent.ts` keeps only the RPC client over `launch`. Remove `findAgentBundle`, `agentBundle`, `upload` and the `/tmp` path. Update `server.ts` and `brain/README.md`.
- Expose `install` for ticket 37's base setup. Base setup itself stays in ticket 37.

## Acceptance

- [x] One contract test runs against the local and fake-ssh transports and covers: a first launch that installs; a second launch that doesn't reinstall; concurrent `install` and `launch`; a pin change that installs alongside the old version; install failure versus launch failure; reconnecting after startup.
- [x] `node src/index.ts` (source mode) starts the Brain without a prior `dist` lookup.
- [x] A real Sprite installs from the registry. Prove it in the opt-in live smoke, not in normal tests.
- [x] Verify that Sandboxes have `npm` on `SANDBOX_PATH` and can reach the registry, or record what base setup must add.

## References

[publish](52-publish-fs-agent-package.md), [Project creation](37-project-creation-and-blueprints.md), `brain/src/files/agent.ts`.

## Comments

### 2026-10-29 — Implemented; live smoke written, not run over ssh

`SandboxFsAgent` (`brain/src/files/sandbox-fs-agent.ts`) has the agreed interface;
`agentFileBackend` is now a Layer over it, and `findAgentBundle`, `agentBundle`, the
upload and the `/tmp/oc-fs-agent-*` path are gone. The install identity is
`pinnedFsAgent`, read from the Brain's exact `package.json` pin (as
`OPENCODE_VERSION` is). `FsAgentPackage` has an optional `root` so tests sharing one
disk use their own install roots. `BRAIN_FS_AGENT_PACKAGE` replaces only the
`npm install` argument; the emitted-Brain harness sets it to an `npm pack` tarball,
so normal tests stay offline and out of the developer's home.

Install/launch errors reach the RPC client as a `SocketReadError` cause, which
fails in-flight calls; the client still reconnects on its default schedule. Reserved
install exit code: 97. No launch timeout was added: a hung `npm install` blocks the
first file call on that Sandbox.

Verification: `test/sandbox-fs-agent.test.ts` (8 cases × local and fake-ssh
transports) covers all six listed cases, plus a protocol mismatch. Full
`pnpm run verify` passes. `node src/index.ts` with isolated XDG/HOME reached
`Brain listening` with no `dist` lookup.

Real Sprite: no ssh alias for a Sandbox was set up on this machine, so
`test/live/fs-agent.ts` (added to `test:live`) is typechecked but has not run. The
production `SandboxFsAgent` code was instead run against `sbx-dogfood` through
`SandboxTransports.layer` with an ssh-shaped `sprite exec` wrapper: a fresh `/tmp`
root installed `@alessandrojcm/remote-opencode-fs-agent@0.1.2` from the registry in
about 0.9 s and answered an `access` RPC. The probe directories were removed.
`npm` is on `SANDBOX_PATH` there: dogfood's `~/.local/bin` (Node 26.12, npm 11.20),
and the Sprite image's own `/.sprite/bin/node`/`npm` as fallback, so base setup does
not need to add npm. The live-acceptance box stays open until the ssh-based smoke runs.

## Answer

### 2026-11-05: ssh-based live smoke passed on a fresh Sprite

`test/live/fs-agent.ts` passed (2/2, with its cleanup hook) through the production
`SandboxTransports.layer` ssh transport against a disposable, ownership-marked
`sbx-live53-20261105-cec05e`. The Sprite's default image had no Node in `~/.local/bin`, so this
exercised the base image's `/.sprite/bin/node` v24.22.1 and `npm` 12.0.2 on `SANDBOX_PATH`.
`npm view` returned the pin, and a fresh `/tmp/fs-agent-live-*` root installed
`@alessandrojcm/remote-opencode-fs-agent@0.1.2` from the registry. The launched agent then
answered `access` (about 3.6 s for install plus launch). Its root was removed.

Fixture shape: `apt-get install openssh-server rsync`; `tooling/dogfood/setup-sshd.sh`
(key-only sshd on `127.0.0.1:2222` as a Sprite Service); a one-off ed25519 key; a pinned host key;
and an isolated ssh config whose `ProxyCommand` is `sprite proxy -W :2222`. A temporary `ssh` shim
on `PATH` forced that config, which left `~/.ssh/config` unchanged. The fixture's `.bashrc` `bind`
lines were guarded with `[[ $- == *i* ]]`; unguarded, they add warnings to every routed command's
stderr. After the ownership-nonce check, the Sprite was destroyed, the one-off key was deleted and
`sprite list` showed only the dogfood pair, which was untouched.

Ticket 37's base setup does not need to add npm. It must still install sshd/rsync and guard the
image's `.bashrc` `bind` lines.

**Correction (2026-11-06): the other live failures.** Yesterday's note blamed the spawner. That
was wrong; there were two causes.

1. **Fallout of this ticket.** `test/live/spawner.ts` called `agentBackend(undefined, …)`, whose
   default is the laptop-local `npm pack` tarball and temporary root. Before this ticket the agent
   was uploaded, so that worked; now the remote `npm install` of a local path fails. The spawner's
   pid-file `forget` removes through the fs agent and ignores errors (bounded by
   `REMOTE_STOP_TIMEOUT`), so the files stayed while remote sessions stopped correctly. The suite
   now passes `pinnedFsAgent`, as `sandbox-contract.ts` already did.
2. **Intermittent ssh hangs, not caused by this ticket.** The Sprite image's OpenSSH 10.2 sshd
   applies the default `PerSourcePenalties`. Every `sprite proxy -W` connection arrives from one
   address (`10.0.0.2`), and each is preceded by an extra TCP connection that closes before
   authenticating. Each earns a `noauth` penalty. A burst of fresh connections (for example, the
   live suites' polling without ControlMaster) passes the 15 s threshold, and sshd then refuses
   **all** Sandbox ssh for 16 s (`kex_exchange_identification: banner line 0: Not allowed at this
   time`). `sprite proxy` does not pass that close back to the client, so an attempt hangs instead
   of failing. Evidence: the sshd log showed `activating ipv4 penalty of 16 seconds for penalty:
   connections without attempting authentication` at each hang, and both plain `ssh … cat` and the
   product line hung in adjacent pairs. A local, ssh-free repro had 0/200 hangs.

Verification on a second disposable fixture, `sbx-live53b-20261106-b8e5c4` (since destroyed): the
fixed spawner suite passed 6/6 before the sshd change. A 100-attempt streamed-stdin repro had 2/100
hangs at the default and 0/100 with `PerSourcePenalties no`, with no new activations. With that
setting, `test:live` passed 16/16 sequentially (90 s) and with its default parallel files (24 s),
without ControlMaster. On 2026-11-06 the User approved adding `PerSourcePenalties no` to
`tooling/dogfood/setup-sshd.sh`, with an assertion in `tooling/test/dogfood.test.ts`. Production
connections are multiplexed (`ControlMaster auto`, `ControlPersist 60`) and so less exposed. The
persistent `sbx-dogfood` picks the setting up only on its next `dogfood:apply`.
