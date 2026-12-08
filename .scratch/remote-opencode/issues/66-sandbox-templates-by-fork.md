# Create Sandboxes by forking a prepared template

Type: task
Status: open
Blocked by: 63, 64
Spec: [§4](../spec.md#4-projects-and-sandbox-lifecycle), [Blueprints](../../../docs/blueprints.md)

## Outcome

A new Sandbox starts from a prepared template, with sshd, rsync, Node and the pinned fs agent already installed. It's ready in seconds instead of being set up after creation.

## Context

Today `brain/src/lifecycle/provisioner.ts` and `tooling/dogfood/setup-host.sh` install openssh-server, configure sshd, guard `.bashrc` `bind` lines and install the fs agent on each new Sandbox. Ticket 61 measured ([evidence](../research/sprites-2-spike.md#6-sandbox-setup)):
- The Sprites 2 default image has no `bind` lines.
- Checkpointing a prepared Sandbox took 0.7 s, and forking it 1.2 s. The fork came up with its sshd service running.
- Forks share the template's host key.
- A custom public image took 14.6 s on the first pull and 3.5 s cached.

## Scope

- **Choose the template mechanism:** a checkpointed template Sprite forked per Project (`POST /fork`, body `id` + `new_sprite_name`), or a published image (`config.image_url`). Then decide where Blueprints customize on top.
- **Labels come from the template.** A restricted Brain token can't choose labels, but forks copy the source's labels, so the root-labelled template carries `sandbox` to every fork (probed 2026-12-08; see [64](64-sprites-2-scoped-tokens.md)). Forking is therefore the only way the Brain creates reachable Sandboxes on Sprites 2.
- **Per-fork first boot:**
  - regenerate the sshd host key;
  - check the fs agent version matches the Brain's pin ([53](53-sandbox-fs-agent-install-and-launch.md)).
- **Template upkeep:** rebuild the template when the fs agent pin or base tools change, and keep at most a few checkpoints (the limit is 100 per Sprite; fork depth is 8).
- Drop the `.bashrc` guard for Sprites 2 Sandboxes.

## Acceptance

- [ ] Creating a Project on Sprites 2 forks the template. The Brain reaches the new Sandbox over the internal network with a unique host key, measured create-to-ready.
- [ ] `test:live:lifecycle` passes against a Sprites 2 org.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [37](37-project-creation-and-blueprints.md), [27](27-blueprint-contract.md).

## Comments

### 2026-12-08: template contract from ticket 64

The root setup (`node tooling/sprites-tokens.ts setup`) creates or labels the template as `SandboxNetwork.template` (`sbx-template`, in `contracts/src/sandbox-network.ts`) with `SandboxNetwork.sandboxLabel`. It also makes the org `sshd` grant. Name the template inside the Brain token's `sbx-` prefix: the Brain forks it and must reach it. Setup only ensures it exists and carries the label. Installing sshd and the fs agent and checkpointing it belong to this ticket. `SandboxProvisioner.layerInternal` no longer labels: `connect` refuses a Sandbox without the label, so forking is the only path. Live on 2026-12-08, a restricted Brain child forked a root-labelled template, the fork kept the label, and the Brain reached its `sshd` service over the grant (ticket 64's comment).

