# Publish the fs agent as a pinned npm package

Type: task
Status: open
Blocked by: 31
Slice: A
Spec: [§8](../spec.md#8-security-stack-and-releases)

## Outcome

The fs agent is a published, self-contained npm package that the Brain pins to an exact version. Ticket 53 records why Sandboxes pull it rather than having the Brain upload it.

## Scope

- Move `brain/src/files/fs-agent.ts` and the pieces it needs (`local.ts`, the `SandboxFilesRpcs` contract) into their own workspace package. The Brain consumes the RPC contract from it rather than keeping a copy.
- Ship one bundled entry with zero runtime `dependencies`, so a Sandbox with only `node` and `npm` can run it.
- Add a protocol version constant beside `SandboxFilesRpcs`. The agent reports it at startup, before or outside the ndjson RPC stream.
- The Brain depends on the package at an exact version. That version, not a content hash, is the install identity.
- Decide public versus private publication. Public is recommended: the package contains no secrets, and private would put a registry credential on every Sandbox.
- Add a publish step that runs before any Brain release pinning a new version. Line it up with tickets 28 and 47 rather than building a separate release pipeline.

## Acceptance

- [ ] `npm pack` output installs and runs on a clean machine with only `node`/`npm`, and serves `SandboxFilesRpcs` on stdio.
- [ ] The Brain's existing file contract tests pass against the packaged agent.
- [ ] CI rejects a Brain that pins an fs agent version which isn't published, or doesn't match the workspace package.
- [ ] Publication choice and credentials recorded; no registry token on Sandboxes unless publication is private.

## References

[ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), [release contract](28-brain-release-contract.md), [release pipeline](47-release-pipeline-and-emergency-rollback.md).
