# Make the Sandbox provider swappable

Type: task
Status: open
Priority: low
Blocked by: 31
Slice: A
Spec: [§2](../spec.md#2-architecture-and-ownership), [Effect architecture](../../../docs/agents/effect-architecture.md)

## Outcome

To add a Sandbox provider other than Sprites, you write new Layers and a config entry. You don't edit the Brain's composition root or rewrite Sprites-shaped types.

## Context (2026-10-20, User request; low priority)

Today a "Sandbox provider" spans two seams, and only one of them is provider-neutral:

- **Runtime reach is neutral in shape, but can't be injected.** `SandboxTransport` (`run`/`terminal`/`pull`, `brain/src/routing/transport.ts`) and `SandboxFileBackend` describe no mechanism. The fs agent backend runs on `transport.run`, so a new transport brings file operations with it. However:
  - `Seams.layer` hard-codes `SandboxTransports.layer(ssh)` (`brain/src/seams.ts`), whereas `files` is passed in.
  - `SANDBOX_PATH` prepends `/.sprite/bin`.
  - The `sprite proxy` ProxyCommand lives in the Brain machine's ssh config.
- **Lifecycle is swappable for tests only.** `Sprites` over `SpritesSdk` (`sprites/src/index.ts`) has `layer`/`layerTest`, but the interface is Sprites-shaped: it uses `SpriteInfo` and `ExecResult` from `@fly/sprites`, `RestrictedCredential`, and the `brain-`/`sbx-` prefix policy. Another provider's SDK can't implement it honestly. The Brain doesn't use it; only `worker/src/sprites-exec.ts` imports the package.

## Scope

- `Seams.layer` takes the `SandboxTransports` Layer as an option, like `files`, and the composition root in `brain/src/server.ts` picks it from config. Per-Sandbox settings in the routes file (later, Project records) name the transport kind.
- Move the Sandbox's PATH additions (`/.sprite/bin`) out of the shared `SANDBOX_PATH` constant and into per-transport or per-Sandbox settings.
- Define a provider-neutral lifecycle seam, for example `SandboxProvisioner` (`create`/`get`/`list`/`destroy`), with our own types, probably in `contracts`. `Sprites` becomes one Layer of it; the prefix and credential policy stay inside the Sprites Layer. Coordinate the shape with [ticket 37](37-project-creation-and-blueprints.md) if it lands first, but don't block 37 on this ticket.
- Document what a Sandbox host must provide whatever the provider: POSIX `sh`, `node` for the fs agent, `rsync` for `pull` over ssh, `git`, the Brain's shell path, and Working copies at their routed paths. Put it in `brain/README.md`.
- Optionally, add a second transport, for example the Sprites exec API instead of ssh, to prove the seam. This is not required.

## Acceptance

- [ ] A transport Layer can be swapped through config with no edit to `seams.ts` or `server.ts`, and the existing transport contract suite (`brain/test/transport.test.ts`) runs against every transport Layer.
- [ ] No Brain module outside a Sprites-specific Layer names `/.sprite`, `sprite proxy` or `@fly/sprites`.
- [ ] One contract suite runs the lifecycle seam against the Sprites Layer (over `SpritesSdk.layerTest`) and an in-memory Layer, and its types don't come from `@fly/sprites`.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), [Sprites integration](../../../sprites/README.md), [Brain README](../../../brain/README.md).

## Comments

### 2026-12-08: transport part landed with ticket 63

- `Seams.layer` takes `transports` (a `SandboxTransports` Layer) as an option. `server.ts` picks it through `spriteTransports` from `BRAIN_SANDBOX_TRANSPORT`. A new transport kind still needs a case there, so swapping through config alone is not yet done.
- `SANDBOX_PATH` is gone. Each transport owns its PATH (`SshTarget.path`, and routes-file `ssh.path`), and `/.sprite` now appears only in `routing/sprites-transport.ts` and provisioning scripts.
- `transport.test.ts` runs the contract against `layer`, `layerLocal` and `sprites-internal`.
- Not done:
  - the provider-neutral lifecycle seam;
  - the Sandbox host requirements doc;
  - `base-setup.ts` `PROFILE_REGION` still naming `/.sprite/bin`.
