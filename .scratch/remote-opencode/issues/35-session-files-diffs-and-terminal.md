# Add Session files, changes, revert and Sandbox terminal

Type: task
Status: resolved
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

- [x] Live shell/file edits match displayed files/diffs and per-step revert restores the expected Sandbox content.
- [x] Terminal keyboard/input and resize work at phone viewport sizes and through the deployed WebSocket gateway.
- [x] No browser capability opens a Brain terminal or crosses Project boundaries.
- [x] Browser/integration tests cover file selection, reconnect/closed terminal, revert failure and missing snapshots.

Live evidence (2026-11-05): [deployed-gateway acceptance](../research/live-35-20261105.md). Viewport sizes are desktop-Chromium viewports through the production Access gateway, not physical phone proof (ticket 49). The Project-boundary check covers two distinct Sandboxes and the Brain; the `fs.list` symlink finding below is unchanged. The fixture Brain needed a local `effect` peer link to boot. That link is a limit of this fixture's evidence: ticket 36's `packageExtensions` runtime fix is now integrated in the Root checkout but was not part of this live run.

## References

[PWA/native capabilities](06-pwa-sign-in-and-api-contract.md), [routed seams](22-path-routed-host-seams.md). Do not promise snapshots survive Reset.

## Implementation notes

- The PWA uses the routed OpenCode APIs and a lazy Ghostty module; live acceptance remains open. _(Historical, 2026-10-28: superseded by the 2026-11-05 live evidence above.)_
- Local verification passed: 43 Chromium PWA tests, two built-shell tests, PWA build/typecheck, and the Session-scoped undo gateway regression. Revert distinguishes staged history from demonstrated file restoration and requires boundary-specific confirmation before sending commits the rewind. Browser-owned retained terminals can be resumed or closed after reopening.
- The pinned Effect client's staged-revert request serializes an omitted `files` as `null`. The gateway rejects it, so the PWA sends the same endpoint with only `messageID`; OpenCode defaults to restoring files.
- Pre-existing boundary finding: the gateway already admitted `fs.list` before this ticket. The pinned `@opencode/core` implementation follows a directory symlink without the realpath containment check used by `fs.read`. A direct browser request naming such a symlink may list outside the selected Working copy in its Sandbox. This is not evidence of cross-Project access between distinct Sandboxes. Report it separately; hiding symlinks in the UI is not authorization.

## Answer

Resolved on 2026-10-28 at the User's explicit request. Implemented routed Files/Changes views, file mentions, staged per-step revert with confirmation, and lazy Ghostty terminals with retained-terminal recovery. Browser/integration coverage and local build/typecheck passed; final shared-workspace verification passed 403 tests with three existing skips, plus builds, typechecks, Effect lint, formatting and lint.

_Historical (2026-10-28), superseded by the 2026-11-05 live evidence above: the first and third acceptance items have since passed live, and the second passed through the deployed gateway at desktop-Chromium phone-sized viewports. The original text follows unchanged._

Closure does not assert the unchecked live acceptance above: deployed shell/file/revert coherence, phone keyboard/resize through the WebSocket gateway, and the full browser capability boundary remain unverified. Target-phone integration remains with ticket 49. The pre-existing `fs.list` symlink-containment finding above is unchanged and is not isolation proof. No production deployment was performed for this ticket.

## Comments

- 2026-12-07: The PWA views built here were removed under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md); the stock OpenCode app provides files, diffs, revert and the terminal over the same routed Brain.
