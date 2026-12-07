# Implement Brain-originated Web Push and notification navigation

Type: task
Status: resolved
Blocked by: 39, 44
Slice: E
Spec: [§6, §10 E](../spec.md#6-sleep-live-updates-and-notifications)

## Outcome

The User can leave the PWA and return to the correct Session from a completion or approval notification.

## Scope

- Implement ticket 44's durable subscriptions/presence, ownership checks, endpoint restrictions, send/retry and coordinated Task release.
- Read VAPID from fnox and send on the Brain; add notification permissions/subscription controls to onboarding/Settings.
- Implement service-worker push/click with restart-safe navigation and expired Sign-in return-to-Session.
- Suppress notifications for the relevant visible Session and handle revoked permissions/dead subscriptions cleanly.

## Acceptance

- [ ] Persist/reload subscriptions and prove unauthorized subscription changes and unsafe destinations are rejected.
- [ ] Exercise completion, permission and question events, suppression, sender/restart failures and bounded retries without premature Task release.
- [ ] Actually tap a notification through sleeping Brain and expired Sign-in, including a restarted service worker.
- [ ] Record browser receipt/API result separately from visible desktop delivery; report OS suppression honestly and do not infer iOS proof.
- [ ] No Worker VAPID sender, privileged URL token or private service-worker data cache is introduced.

## References

[Scoped push evidence](07-web-push-from-the-sprite.md). The old spike's successful `showNotification()` and two-second linger do not satisfy this ticket.

## Answer

Superseded on 2026-12-07 by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md): the PWA was dropped in favour of the stock OpenCode clients. Notifications come from OpenCode's own push: see [59](59-opencode-push-replaces-web-push.md). The Brain-side delivery from [44](44-push-delivery-contract.md) is removed there once OpenCode's push is confirmed.
