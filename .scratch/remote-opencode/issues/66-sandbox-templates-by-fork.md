# Create Sandboxes by forking a prepared template

Type: task
Status: resolved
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

- [x] Creating a Project on Sprites 2 forks the template. The Brain reaches the new Sandbox over the internal network with a unique host key, measured create-to-ready.
- [x] `test:live:lifecycle` passes against a Sprites 2 org.
- [x] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [37](37-project-creation-and-blueprints.md), [27](27-blueprint-contract.md).

## Comments

### 2026-12-08: template contract from ticket 64

The root setup (`node tooling/sprites-tokens.ts setup`) creates or labels the template as `SandboxNetwork.template` (`sbx-template`, in `contracts/src/sandbox-network.ts`) with `SandboxNetwork.sandboxLabel`. It also makes the org `sshd` grant. Name the template inside the Brain token's `sbx-` prefix: the Brain forks it and must reach it. Setup only ensures it exists and carries the label. Installing sshd and the fs agent and checkpointing it belong to this ticket. `SandboxProvisioner.layerInternal` no longer labels: `connect` refuses a Sandbox without the label, so forking is the only path. Live on 2026-12-08, a restricted Brain child forked a root-labelled template, the fork kept the label, and the Brain reached its `sshd` service over the grant (ticket 64's comment).


### 2026-12-08: implemented; live-verified on Sprites 2

**Mechanism.** The template is a checkpointed Sprite that is forked per Project, not a published image. Forking is the only way a restricted token gets labelled Sandboxes. It was also faster in ticket 61 (1.2 s against 3.5–14.6 s), and nothing blocked it.

**Design** (`SandboxProvisioner.layerInternal`, `brain/src/lifecycle/provisioner.ts`):
- **Template contents.** `templateSetup(fsAgent)` installs the base packages (openssh-server, rsync, git, curl, gnupg), the pinned fs agent through the fs agent's own install lines (`fsAgentInstallLines`, now exported), and `BASE_SETUP` (fnox, the Connector provider, login-shell activation). It adds no key, sshd config or service. The Brain runs it with its child token through Sprites exec.
- **Checkpoint identity.** The checkpoint id is `ro-<sha256 of the script, 16 hex>`; the script embeds the fs agent's spec and version. So a new fs agent pin, a new spec (tarball) or a change to the base tools or base setup gives a new id, and the next `create` rebuilds the template.
- **`create`.** It is serialised by a semaphore. It checks that the template exists and carries the label, then lists its checkpoints and builds the current one when it is missing. A build is: exec `templateSetup`, check the fs agent version, checkpoint, then prune the Brain's own oldest `ro-*` checkpoints down to `keepCheckpoints` (3). Foreign checkpoints are never pruned, and a failed delete is only logged. `create` then forks the template and refuses a fork without the label. Fork depth is always 1.
- **`connect`** is the fork's first boot. It requires the label, then runs `infraSetup("internal")`, which writes sshd's config, generates the fork's own host key (the template has none) and authorizes the Brain key. It registers the sshd service and pins the host key. It does not check the fs agent again: the checkpoint id names its version, the template build checked it, and base setup installs the pin anyway (Entire review, 2026-12-09).
- **`.bashrc` guard.** It now runs only on `loopback` (Sprites 1), and `internal` exec scripts add the mise shims to PATH.
- **Sprites.** `listCheckpoints` and `deleteCheckpoint` were added to `SpritesSdk`, `Sprites`, `layerTest` and the fake API.
- **Config and lifecycle.** New `BRAIN_SANDBOX_TEMPLATE` (default `sbx-template`); `server.ts` passes the template and `config.fsAgent`. `LifecycleOptions.sandboxPrefix` (default `sbx-`) is for live suites.
- **Sprites 1** (`SandboxProvisioner.layer`) is unchanged apart from the shared script refactor.

**Tests.** `provisioner.test.ts` covers:
- the template built once for two concurrent creates;
- a rebuild on a pin change, with pruning that keeps the foreign `v1`;
- a missing or unlabelled template;
- a template build whose fs agent is not the pin, which checkpoints nothing;
- no `.bashrc` guard on `internal`;
- a template with no key, config or service;
- `prunableCheckpoints`, and all scripts passing `bash -n`.

`sprites/test/service.test.ts` covers checkpoint list and delete. `test/live/lifecycle.ts` gained a Sprites 2 mode, and `test/live/templates-by-fork.ts` is the root-token driver.

**Live.** Org `alessandro-cuppari-sprites-2`, run `kfxl1`.
- **Setup.** The root token made the Brain-shaped `t66-kfxl1-brain`, the empty template `t66sbx-kfxl1-template` with label `t66-kfxl1-s`, and an org grant. It minted a Brain-shaped child: `name_prefix t66sbx-kfxl1-`, `max_sprites` 4, ticket 64's actions.
- **`test:live:lifecycle`** ran on the Brain Sprite with that child over the internal network: **7 passed**, 6 skipped (the Secrets Connector block).
  - **Project 1 (Hello-World)** built and checkpointed `ro-8fe4311fcf60cd3a`, then forked. **Create-to-ready was 29.0 s**, including the template build.
  - **Project 2 (Spoon-Knife)** forked the ready template. **Create-to-ready was 6.3 s.**
  - Both forks carried `t66-kfxl1-s`, their host keys differed, and each pin matched its Sandbox's key.
  - The template ended with one checkpoint and no `~/.config/remote-opencode/sshd`.
- **Cleanup.** The child was revoked, and `tokens/self` then refused it. All Sprites were destroyed and the grant deleted. The driver's listing right after the destroys still showed two Sprites (lag). A later root listing of the org showed 0 Sprites and 0 grants, and the driver now waits for the listing to settle. No Sprites 1 resource was touched, and no token was printed.

**Not run.**
- The Sprites 1 `test:live:lifecycle`: its code path is unchanged, and Sprites 1 resources were off-limits.
- A real Brain booted with `BRAIN_SANDBOX_TRANSPORT=sprites-internal` (ticket 67).

**Open.**
- On Sprites 2 a fork has only the template's labels, so `remote-opencode-secrets` (Secrets Connector admission) and the per-Project label are not applied. Admission there needs another mechanism, such as a second root-labelled template.
- Ticket 67's dogfood setup must run `tooling/sprites-tokens.ts setup` so that `sbx-template` exists; the first Project creation then builds it.
