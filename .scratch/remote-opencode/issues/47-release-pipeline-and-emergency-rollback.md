# Implement coordinated releases and emergency Brain rollback

Type: task
Status: open
Blocked by: 28, 39
Slice: E
Spec: [§8, §10 E](../spec.md#8-security-stack-and-releases)

## Outcome

GitHub Actions delivers compatible product releases with a recovery route independent of the broken Brain application.

## Scope

- Implement ticket 28's delivery/artifact/version-retention and emergency recovery contract.
- Release the Brain first, then PWA/Worker together; retain one-release additive RPC compatibility and CI/client version checks.
- Support plugin-only reload versus server restart with active-turn continuity; version-check plugins and retain healthy code on failed load.
- Document the pinned OpenCode internal-seam audit and migration/rollback limits.

## Acceptance

- [ ] CI builds/typechecks/tests before deployment and rejects incompatible version pins.
- [ ] Exercise a normal release, plugin failure, broken server/deploy and recovery via restricted out-of-band exec.
- [ ] Mid-tool release tests show no orphaned-command overlap or premature Task release.
- [ ] A previous PWA can operate during the Brain-first compatibility window; version mismatches are visible.
- [ ] Recovery instructions work without editing live Brain plugins or requiring an org token.

## References

[Plugin release decision](16-brain-plugin-placement.md), [crash/reload findings](24-probe-brain-plugin-registration.md), [stack/release order](25-control-plane-stack.md).
