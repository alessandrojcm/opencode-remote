# Implement stable private Preview registration and Tunnel transport

Type: task
Status: open
Blocked by: 33, 37
Slice: D
Spec: [§7](../spec.md#7-previews-and-background-jobs)

## Outcome

A Preview has a stable private URL and definition, with Control plane-managed routing to its current Sandbox.

## Scope

- Persist named Working-copy-scoped command/directory/port/enabled definitions on the Brain; expose Project-scoped registration/start operations.
- Return the external URL before startup; distinguish stopped, starting, ready and failed with useful errors and explicit Stop disabling auto-start.
- Implement runtime Tunnel/DNS/Access provisioning, separate protected origins, Sandbox connector-token delivery and multi-port ingress without a custom Sandbox router.
- Wake the current Sandbox, check readiness and relay HTTP/WebSocket traffic. Coordinate resources from product records without moving their source of truth to Cloudflare.

## Acceptance

- [ ] Registration returns a stable URL before command launch and validates Working copy/port/Project scope.
- [ ] A real warm wake serves redirects, two local ports and browser HMR behind Access; direct origin access cannot bypass authorization.
- [ ] Explicit Stop stays stopped; failed readiness exposes a useful bounded failure instead of endless restart retries.
- [ ] Provisioning retries account for partial resources without duplicate/conflicting routes or leaking credentials.
- [ ] Do not claim production-active Preview reliability until ticket 43 implements lifetime holds and Reset integration.

## References

[Ticket 12 design](12-previews-and-background-jobs.md), [probe and cleanup](../research/cloudflared-previews.md). Alchemy owns deployment resources; runtime changes are not an Alchemy reconcile loop.

## Comments

- 2026-12-07: Preview transport is unaffected by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md); Preview access from the phone goes through Cloudflare One like the relay ([56](56-production-relay-and-pairing.md)).
