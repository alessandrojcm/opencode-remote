# Implement coordinated releases and emergency Brain rollback

Type: task
Status: open
Blocked by: 28
Slice: E
Spec: [§8, §10 E](../spec.md#8-security-stack-and-releases)

## Outcome

GitHub Actions delivers compatible product releases with a recovery route independent of the broken Brain application.

## Scope

- Implement ticket 28's delivery/artifact/version-retention and emergency recovery contract.
- Release the Brain first, then PWA/Worker together; retain one-release additive RPC compatibility and CI/client version checks.
- Support plugin-only reload versus server restart with active-turn continuity; version-check plugins and retain healthy code on failed load.
- Document the pinned OpenCode internal-seam audit and migration/rollback limits.
- Stage authenticated immutable artifacts under one deployment lock; gate new
  work and apply ticket 28's safe activation rules rather than racing active turns.
- Expose product release identity/compatibility and intended active server/plugin
  generations, distinct from the OpenCode pin and code staged on disk.
- Follow the [recorded update proposal](../../../docs/product-updates.md).
  User-facing browser detection and safe refresh belong to ticket
  [55](55-product-update-detection-and-safe-pwa-activation.md), not a second pipeline.

## Acceptance

- [ ] CI builds/typechecks/tests before deployment and rejects incompatible version pins.
- [ ] Deployment requires the exact published fs-agent artifact after build;
      interrupted/concurrent staging and invalid artifacts retain the current release.
- [ ] Activation tests exercise admission/drain races and report the intended
      active release/generations, not merely healthy fallback code.
- [ ] Exercise a normal release, plugin failure, broken server/deploy and recovery via restricted out-of-band exec.
- [ ] Mid-tool release tests show no orphaned-command overlap or premature Task release.
- [ ] A previous PWA can operate during the Brain-first compatibility window; version mismatches are visible.
- [ ] Recovery instructions work without editing live Brain plugins or requiring an org token.

## References

[Plugin release decision](16-brain-plugin-placement.md), [crash/reload findings](24-probe-brain-plugin-registration.md), [stack/release order](25-control-plane-stack.md).

[Product update proposal](../../../docs/product-updates.md),
[OpenCode updater research](../research/opencode-auto-update.md),
[browser update follow-up](55-product-update-detection-and-safe-pwa-activation.md).

## Comments

- 2026-12-07: Was blocked by 39 (superseded by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)). Releases no longer ship a PWA; the Worker becomes the relay ([56](56-production-relay-and-pairing.md)).
- 2026-12-10: [Ticket 70](70-ci-dogfood-deploys.md) is an interim pipeline, not this ticket.
  `deploy-dogfood.yml` deploys the dogfood Brain runtime on each verified `main` push. It mints a
  30-minute child token with only `read, exec, fs, proxy` on the Brain, waits for the fs agent
  publication, verifies and checks `/healthz`, and on failure reactivates
  `~/remote-opencode-runtime.previous` and fails the run. It doesn't cover:
  - turn drain or the mid-tool release tests;
  - database migrations (rollback restores code only);
  - the Sandbox or the Worker (Worker deploys remain manual);
  - compatibility windows;
  - recovery when the Brain is broken.
