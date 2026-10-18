# Add Session files, changes, revert and Sandbox terminal

Type: task
Status: open
Blocked by: 34
Slice: B
Spec: [§3, §10 B](../spec.md#3-user-experience)

## Outcome

Phone-usable inspection and editing-support views backed by OpenCode's routed APIs, not direct Sprites filesystem/TTY endpoints.

## Scope

- Add Files, Changes, per-step “Revert to here” and `@file` selection using `fs.*`, `vcs.*` and `session.diff`.
- Integrate lazy-loaded ghostty-web with OpenCode Pty creation, resizing, streaming and teardown on the Project Sandbox.
- Show loading/disconnect/revert errors and distinguish absent old snapshot history after Reset.

## Acceptance

- [ ] Live shell/file edits match displayed files/diffs and per-step revert restores the expected Sandbox content.
- [ ] Terminal keyboard/input and resize work at phone viewport sizes and through the deployed WebSocket gateway.
- [ ] No browser capability opens a Brain terminal or crosses Project boundaries.
- [ ] Browser/integration tests cover file selection, reconnect/closed terminal, revert failure and missing snapshots.

## References

[PWA/native capabilities](06-pwa-sign-in-and-api-contract.md), [routed seams](22-path-routed-host-seams.md). Do not promise snapshots survive Reset.
