# Settle Brain release delivery and broken-release recovery

Type: grilling
Status: open
Blocked by: none
Slice: E prerequisite
Spec: [§8, §9](../spec.md#8-security-stack-and-releases)

## Outcome

An agreed way to deliver, retain and recover Brain releases without depending on the release being healthy.

## Questions

- Does CI push through a dedicated Control plane operation or does the Brain pull verified artifacts?
- How are artifacts authenticated, matched to server/plugin versions and retained for rollback?
- How does the User recover when the server or deploy/plugin loader itself is broken, bypassing OpenCode through restricted Sprites exec?
- How are server restart, plugin-only reload, in-flight turns and incompatible database changes handled?

## Acceptance

- [ ] Record the chosen delivery, version-retention, rollback and emergency recovery contract.
- [ ] Keep Brain-first release order, one-release additive RPC compatibility and PWA/Worker deployment together.
- [ ] Separate plugin hot reload from server restart and explain recovery limits for state migrations.
- [ ] Keep product development on a Project Sandbox; no editing deployed Brain plugins as a release mechanism.
- [ ] Update the spec; provide a failure-injection checklist for implementation.

## References

[Plugin placement/release deferral](16-brain-plugin-placement.md), [registration/crash findings](24-probe-brain-plugin-registration.md), [stack](25-control-plane-stack.md).

## Comments

### 2026-10-29 — Coordinated update proposal

[Coordinated product updates](../../../docs/product-updates.md)
records the recommended starting point: CI-delivered verified artifacts through
authenticated Sprites exec, immutable staging, separate activation, and recovery
independent of the embedded Brain. This is not independent upstream auto-upgrading
or an always-awake polling daemon.

This ticket remains open for artifact authentication, release retention,
admission/drain semantics, compatibility metadata and migration/rollback policy.
Ticket [47](47-release-pipeline-and-emergency-rollback.md) owns pipeline/runtime
implementation; ticket [55](55-product-update-detection-and-safe-pwa-activation.md)
owns product update detection and safe browser activation after that contract.

Source: [OpenCode updater findings](../research/opencode-auto-update.md).
- 2026-12-07: Under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md) the release unit no longer includes a PWA build or browser activation.

### 2026-12-10 — Interim CI deploys (ticket 70)

[Ticket 70](70-ci-dogfood-deploys.md) added an interim pipeline: `deploy-dogfood.yml` deploys the
dogfood Brain runtime after every verified push to `main`. It uses a 30-minute deploy token limited
to the Brain Sprite, keeps the fs agent publication gate, checks health and rolls back to the
recorded previous release. It settles none of this ticket's questions. It has no artifact
authentication beyond the checked-out commit and no compatibility metadata. It doesn't drain
in-flight turns, and it has no migration policy: rollback restores code only. The Brain pulls
nothing, and recovery when the Brain itself is broken is still `sprite exec` by hand.
