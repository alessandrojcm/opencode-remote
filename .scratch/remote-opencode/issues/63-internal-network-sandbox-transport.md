# Reach Sandboxes over the Sprites 2 internal network

Type: task
Status: resolved
Blocked by: None
Spec: [§2](../spec.md#2-architecture-and-ownership)

## Outcome

The Brain's ssh transport reaches each Sandbox's sshd at `sshd--<sandbox>.sprite.internal:2222` through a Sprites service grant. It no longer uses `sprite proxy`, a ProxyCommand, or a Sprites token on the transport path.

## Context

Ticket 61 compared the two Sprites 2 options ([evidence](../research/sprites-2-spike.md#3-native-ssh-namedefaultorgspritesdev)):

- **Native SSH** (`NAME--default--ORG@sprites.dev`): real exit codes and signals (143/137, no 255 ambiguity), and the remote command ends with its client. But it's capped at **16 concurrent sessions per Sprite**, and an idle ControlMaster neither holds nor wakes the Sandbox.
- **Our sshd as an internal TCP service:** the same semantics as today's transport.
  - No platform session cap.
  - An open connection holds the Sandbox awake, and its closing lets the Sandbox sleep about 30 s later.
  - A new connection wakes a sleeping Sandbox in 2–4 s.
  - Org-scoped label grants (`brain` → `sandbox`, service `sshd`) cover new Sandboxes without per-Sandbox grants.
  - Every connection arrives from one proxy address (198.18.0.1), so `PerSourcePenalties no` stays.

This ticket takes the internal network. Today the transport is wired in `brain/src/server.ts`, `brain/src/config.ts`, `brain/src/lifecycle/provisioner.ts`, `brain/bin/brain-service` and `tooling/dogfood/{bootstrap.ts,start-brain.sh,setup-sshd.sh}`.

## Scope

- **Sandbox side:**
  - sshd listens on `0.0.0.0:2222` with the existing key-only config, registered as a `--protocol tcp` Sprite service.
  - Raise `MaxSessions` above the default 10 (the spike hit "Session open refused by peer" at the default).
  - Regenerate the host key on a Sandbox's first boot, because forks share the template's key ([66](66-sandbox-templates-by-fork.md)).
- **Brain side:**
  - The ssh config targets `sshd--<sandbox>.sprite.internal`, port 2222, with no ProxyCommand.
  - Known-hosts handling must survive a Reset replacing the Sandbox under a new name.
- **Grants:** label the Brain and Sandboxes at creation, and keep one org-scoped grant for `sshd`. Provisioning sets the labels; label changes need org-admin rights ([64](64-sprites-2-scoped-tokens.md)).
- **Sleep policy:** the Brain's ControlMaster now decides when a Sandbox may sleep. Choose ControlPersist accordingly, and coordinate with [41](41-background-job-holds.md) for background jobs.
- **Seam:** land this as a transport Layer chosen by config, per [54](54-swappable-sandbox-provider.md). The `sprite proxy` transport stays until the dogfood moves.
- **Cleanup:** keep the remote-stop-before-local-finalizer rule and the unknown-outcome PID records. Plain OpenSSH still returns 255 for remote signals.

## Acceptance

- [x] The transport contract suite (`brain/test/transport.test.ts`) passes against the new Layer.
- [x] `brain/test/live/` passes against a Sprites 2 Sandbox over the internal network:
  - [x] a burst of 20 or more concurrent sessions;
  - [x] a remote kill;
  - [x] a crash-cleanup sweep;
  - [x] wake from cold: verified on the dogfood Sandbox on 2026-12-09 (comment below); wakes from idle sleep and from an API (warm) stop passed earlier.
- [x] No Sprites token is read on the transport path.
- [x] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [54](54-swappable-sandbox-provider.md), [53](53-sandbox-fs-agent-install-and-launch.md), [brain/README.md](../../../brain/README.md).

## Comments

### 2026-12-08: implemented; live-verified except a true cold wake

**Design.**
- **Transport.** `Seams.layer` takes the `SandboxTransports` Layer as an option (`transports`). `server.ts` builds it with `spriteTransports` (`brain/src/routing/sprites-transport.ts`) from `BRAIN_SANDBOX_TRANSPORT`:
  - `sprite-proxy` is the default and is unchanged.
  - `sprites-internal` is the new Layer.

  Both are `SandboxTransports.layerSsh(target)` with a per-Sandbox `SshTarget` (command, host, options, PATH). `layer(ssh, tools)` is the generic alias form.
- **Internal target** (`spritesInternalTarget`): `ssh -F none` to `sshd--<sandbox>.sprite.internal`, port 2222, user `sprite`.
  - The Brain-owned key, with `HostKeyAlias <sandbox>` and `UserKnownHostsFile <dir>/known_hosts/<sandbox>`.
  - `StrictHostKeyChecking yes`, `ControlMaster auto`, `ControlPersist 60`, `ControlPath /tmp/ro-%C`, `ServerAliveInterval 15`.
  - No ProxyCommand and no token. The unit test checks this with `ssh -G`.
- **PATH moved out of the shared constant.** `SANDBOX_PATH` is gone: the transport puts its PATH before every `run` line and terminal.
  - `sprite-proxy`: `~/.local/bin:/.sprite/bin`.
  - `sprites-internal`: adds `/usr/local/share/mise/shims`. On the Sprites 2 image `/.sprite/bin` holds only `fly`, `flyctl` and `sprite-env`, and `node`/`npm` are mise shims (probed 2026-12-08).
  - Routes-file `ssh.path` overrides either.
- **Provisioning** (`SandboxProvisioner.layerInternal`, `BRAIN_SPRITE_LABEL`/`BRAIN_SANDBOX_LABEL`):
  - The Sandbox label is set at create. `connect` adds it to an unlabelled Sandbox.
  - `connect` creates the org grant `remote-opencode-sshd` (service `sshd`, Brain label → Sandbox label) when none joins them.
  - `infraSetup("internal")` writes sshd on `0.0.0.0`. `connect` then registers it through `PUT /services/sshd` (TCP 2222, `restart: always`), checks the endpoint and pins the host key.
- **sshd config.** `SSHD_CONFIG` (still equal to `setup-sshd.sh`) gains `MaxSessions 128`, `MaxStartups 64:30:256` and `ClientAliveInterval 30`/`ClientAliveCountMax 4`. `PerSourcePenalties no` stays.
- **Host keys and Reset.**
  - The Service command `SSHD_START` and setup both regenerate the host key when `ssh_host_ed25519_key.owner` ≠ `hostname`, which catches forks.
  - Pins are per Sandbox name, written from the exec channel. A Reset under a new name gets its own pin; the same name is overwritten.
- **Sleep policy.** It is in brain/README "Sandbox transports".
  - `ControlPersist 60` means the Sandbox sleeps about 90 s after the Brain's last session.
  - The fs agent connection holds the Sandbox for the Brain's lifetime once used. That is for ticket 41 to change.
  - `ClientAlive*` frees Sandboxes from a sleeping Brain within 2 min.
- **Crash cleanup.** `bin/brain-service` also kills this user's `ssh: /tmp/ro-* [mux]` masters, which have no ProxyCommand to find them by. The live title was `ssh: /tmp/ro-eae5ab…[mux]`.

**Tests.**
- `transport.test.ts` runs the contract against `sprites-internal` (over the fake ssh, which now skips option arguments), plus target, PATH and pin-per-name tests.
- `provisioner.test.ts` covers `layerInternal` in the shared contract and checks labels, the single grant, the TCP service, re-pinning and a failed setup.
- New live files: `test/live/network.ts` (burst, remote kill, sweep) and `transport.ts` (`BRAIN_LIVE_TRANSPORT`), plus the driver `test/live/sprites-internal.ts`.

**Live** (org `alessandro-cuppari-sprites-2`, driver run `s2-t63-q11ma`, from Brain-shaped Sprite `-brain` to `-sbx`):
- **Provisioning.** `connect` took 9.4 s. Service `exposure: internal`, `tcp://sshd--…-sbx--default.sprite.internal:2222`; grant `labels_all` b → s. First connect 334 ms.
- **`test:live`: 20/20 passed**, using the pinned fs agent from the registry, pre-installed as base setup does:
  - `network.ts`: a 24-session burst from no connection and then over a master; a remote `kill -TERM $$` read as 255; a SIGKILLed client left `sleep 300` alive and `sweepEarlierBoots` killed it and removed its pid file.
  - `sandbox-contract` (8), `spawner` (6), `fs-agent` (2) and `watcher` (1).

  An earlier run without the pre-install failed two pid-file checks: the first agent install exceeded the 5 s removal timeout.
- **Idle sleep** (API status every 10 s after `ssh -O exit`, no Brain connection left): `running` until 30 s, `warm` from 40 s. A new connection woke it in 2.0 s.
- **Warm stop** (`POST /stop`): still `warm` after 15 min, never `cold`. A connection then woke it in 1.9 s (earlier runs 1.5 s). **A true cold wake is UNVERIFIED**, so the ticket stays open.
- **Fork** of the provisioned Sandbox: labels and the sshd service carried over; the host key was regenerated (`root@…-fork`, `.owner` = the fork's hostname).
- **Observation.** A `setsid nohup` ticker started over ssh kept the Sandbox `running` for 90 s (no tick gap) in two runs. Sleep was therefore read from the API instead. Whether ssh-started background jobs hold Sandboxes awake matters for ticket 41.
- **Cleanup.** All runs (`c2cxj`, `jpwkf`, `scw1c`, `q11ma`) destroyed their Sprites and grants. The org listing was confirmed empty afterwards. No Sprites 1 resource was touched, and no token was printed.

**Open.**
- A true cold wake.
- The Brain Sprite's label at creation belongs to the dogfood bootstrap (ticket 67).
- A restricted Brain token cannot label or create grants (ticket 64), so the grant needs creating at setup there.

### 2026-12-09: true cold wake verified on the Sprites 2 dogfood (ticket 67)

- `sprite-env stop --cold`, run inside `sbx-dogfood`, was accepted (`{"accepted":"stop","mode":"cold"}`).
- Afterwards the Sandbox's `/proc/uptime` read 81 s (from about 4 h), and its `sshd` and fs agent processes were 78–79 s old.
- On the Brain, the ssh client that reconnected to `sshd--sbx-dogfood.sprite.internal:2222` was 82 s old. So the Brain's connection over the internal network woke the cold Sandbox in about 4 s, boot included.
- `dogfood:verify` (routed read, routed shell, pinned-host-key ssh) then passed.
- API sampling every 2–3 s never caught `cold`, because the wake was immediate. The uptime reset is the evidence.

The run came from the dogfood driver, not `brain/test/live/`; the same transport and sshd config are used. With this the acceptance is met. The open items that went to 64 and 67 are done there: the Brain is labelled at creation and the grant comes from the root setup.

New finding, in ticket 67: the Brain's lifetime fs agent session keeps both the Brain and the Sandbox awake, so neither sleeps when idle (ticket 41).
