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
