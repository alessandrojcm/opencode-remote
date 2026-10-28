# Build Projects, onboarding and configuration Settings screens

Type: task
Status: open
Blocked by: 35, 38
Slice: C
Spec: [§3, §4, §5](../spec.md#3-user-experience)

## Outcome

The User can create/manage Projects and configure the Brain through the PWA rather than scripts.

## Scope

- Add onboarding checklist and Projects/New Project/Project views with repository picker, Blueprint/setup inputs, Sessions and Sandbox status.
- Surface Reset busy-Session/interruption confirmation, WIP/discard and optional history-deletion choices with clear progress/failures.
- Add Config repo attachment/Sync/Rollback/load-error UI, Project-scoped Secrets by name and separate Brain token status/manual replacement. Require explicit Project selection for Secret management; encrypted values belong to that Project's repo, not global OpenCode config (ticket 36, User correction 2026-10-28).
- Show read-only Blueprint versions, Secret requirements, usage and out-of-date indicators. Do not activate “Edit in a Session” without the deferred design.
- Provide Settings extension points for provider/MCP, notifications and Brain recovery, owned by their respective tickets.

## Acceptance

- [ ] Browser tests exercise create/setup edit/Reset/removal, failure displays and destructive confirmations.
- [ ] Settings never displays stored Secret values and handles conflict/rollback when OpenCode is unhealthy.
- [ ] Onboarding distinguishes optional Config repos/notifications from prerequisites needed to run work.
- [ ] All screens are phone-usable; not-yet-supported actions are not presented as working features.

## References

[Seven-screen scope](06-pwa-sign-in-and-api-contract.md). Preview/hold controls are ticket 43, login controls ticket 40 and recovery controls ticket 46.
