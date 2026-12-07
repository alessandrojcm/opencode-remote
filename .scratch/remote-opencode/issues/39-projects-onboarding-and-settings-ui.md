# Build Projects, onboarding and configuration Settings screens

Type: task
Status: resolved
Blocked by: 35, 38
Slice: C
Spec: [§3, §4, §5](../spec.md#3-user-experience)

## Outcome

The User can create/manage Projects and configure the Brain through the PWA rather than scripts.

## Scope

- Add onboarding checklist and Projects/New Project/Project views with repository picker, Blueprint/setup inputs, Sessions and Sandbox status. Follow [ticket 27](../../../docs/blueprints.md): show availability separately from setup warnings, attempted/successful versions and fatal infrastructure errors.
- Surface Reset busy-Session/interruption confirmation, WIP/discard and optional history-deletion choices with clear progress/failures.
- Add Config repo attachment/Sync/Rollback/load-error UI, Project-scoped fnox Secret names/status and separate Brain token status/manual replacement. Require explicit Project selection; Projects own fnox/provider choices, development plaintext is allowed and live-service credentials come from Doppler through an explicitly selected profile/Connector (ticket 27, User correction 2026-11-05). Keep existing age-specific Secret APIs/files unchanged without migration; do not present them as generic plaintext/Doppler mutation support or add a product key-provisioning screen.
- Show read-only Blueprint versions, Secret requirements, usage and out-of-date indicators. Do not activate “Edit in a Session” without the deferred design.
- Provide Settings extension points for provider/MCP, notifications and Brain recovery, owned by their respective tickets.

## Acceptance

- [ ] Browser tests exercise create/setup edit/Reset/removal, failure displays and destructive confirmations.
- [ ] Settings never displays stored Secret values and handles conflict/rollback when OpenCode is unhealthy.
- [ ] Onboarding distinguishes optional Config repos/notifications from prerequisites needed to run work.
- [ ] All screens are phone-usable; not-yet-supported actions are not presented as working features.

## References

[Seven-screen scope](06-pwa-sign-in-and-api-contract.md). Preview/hold controls are ticket 43, login controls ticket 40 and recovery controls ticket 46.

## Answer

Superseded on 2026-12-07 by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md): the PWA was dropped in favour of the stock OpenCode clients. Projects, onboarding and Settings become agent-driven operations: see [57](57-brain-operations-as-agent-tools.md) and, for Secrets, [58](58-secrets-without-the-model.md). Nothing from this ticket was implemented.
