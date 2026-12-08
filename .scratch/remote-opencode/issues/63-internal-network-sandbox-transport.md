# Reach Sandboxes over the Sprites 2 internal network

Type: task
Status: open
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

- [ ] The transport contract suite (`brain/test/transport.test.ts`) passes against the new Layer.
- [ ] `brain/test/live/` passes against a Sprites 2 Sandbox over the internal network:
  - a burst of 20 or more concurrent sessions;
  - a remote kill;
  - a crash-cleanup sweep;
  - wake from cold.
- [ ] No Sprites token is read on the transport path.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [54](54-swappable-sandbox-provider.md), [53](53-sandbox-fs-agent-install-and-launch.md), [brain/README.md](../../../brain/README.md).
