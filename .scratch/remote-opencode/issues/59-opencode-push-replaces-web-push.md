# Confirm OpenCode's own push, then remove the product Web Push

Type: task
Status: open
Blocked by: 56
Slice: E
Spec: [§6](../spec.md#6-sleep-live-updates-and-notifications)

## Outcome

Turn-completion and permission/question notifications on the phone come from the OpenCode app and server's own push, and the product's Web Push delivery (`brain.push`, `contracts/src/brain-push.ts`, [push delivery contract](../../../docs/push-delivery.md)) is deleted.

## Scope

- The app registered with the embedded Brain on connect (`PUT /api/experimental/push/device/<id>` → 200, 2026-12-06). Find out how OpenCode delivers that push (its relay service, credentials, egress) and whether it works from our embedded server and a sleeping Brain.
- If it works: delete the `brain.push` runtime and protocol, its contracts, VAPID/fnox configuration and the push contract doc; update AGENTS.md's Web Push bullet. Keep the Task-hold lesson (no release linger) if OpenCode's push needs the Brain awake to deliver.
- If it doesn't: record why and decide with the User.

## Acceptance

- [ ] A turn finishing with the app closed produces a visible notification on the phone; tapping it opens the Session.
- [ ] A permission request does the same.
- [ ] Product Web Push code and docs are gone; `pnpm run verify` is green.

## Progress

2026-12-22: the User asked for the unused Web Push code to go. `brain/src/push/protocol.ts`,
`contracts/src/brain-push.ts`, `docs/push-delivery.md`, their tests and the AGENTS.md bullet were
deleted; no runtime, VAPID or fnox configuration existed. The two phone-notification checks above are
not recorded as run, so the ticket stays open for them.
