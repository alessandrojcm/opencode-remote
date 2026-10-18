# Build the embedded Brain and coherent per-Project routing

Type: task
Status: open
Blocked by: 30
Slice: A
Spec: [§2, §10 A](../spec.md#2-architecture-and-ownership)

## Outcome

A product Brain runtime whose Project operations reach the correct Sandbox, with no mounted or copied Working copy on the Brain.

## Scope

- Embed the pinned unforked OpenCode routes on Node; initialise plugin runtime, authentication and restart continuity (User runtime decision, 2026-10-18).
- Route spawns (including git path flags), filesystem/tool operations, Environment, watchers, Pty, snapshot and worktree paths per Project.
- Provide the explicit Sandbox API and stock-OpenCode local package implementation; mirror only plugin-loading directories and warn about unsupported direct host I/O.
- Use provisioned test Sandboxes/route fixtures until product Project creation is available; do not add a competing lifecycle implementation.

## Acceptance

- [ ] Two Projects, including worktrees, cannot route files/processes/snapshots into each other or onto the Brain.
- [ ] Shell edits are immediately visible to files, diffs and snapshots; per-step revert works coherently.
- [ ] Git discovery/identity, `AGENTS.md`, config/plugin reload and Pty work remotely at the selected pin.
- [ ] Sandbox API tests pass remotely and locally; direct host I/O produces the documented warning/failure rather than a silent Working copy mirror.
- [ ] Record the internal-node upgrade audit and run routed integration tests, not just mocked routing tests.

## References

[ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), [seams spike](22-path-routed-host-seams.md), [Sandbox API](23-explicit-sandbox-api-for-plugins.md).
