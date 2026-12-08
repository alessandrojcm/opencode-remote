# Define egress policy and measure the operating envelope

Type: task
Status: open
Blocked by: 40, 43, 59
Slice: E
Spec: [§8, §9](../spec.md#8-security-stack-and-releases)

## Outcome

Concrete externally managed Sprite egress policy and measured usage/cost, not probe timings presented as an SLA.

## Scope

- Enumerate required Connector, provider, MCP, Tunnel, build/package, backup and push destinations for Brain/Sandboxes; obtain User choices for materially restrictive tradeoffs.
- Apply policy from outside Sprites and test allowed operations plus blocked destinations/private-IP behaviour.
- Measure Brain/Sandbox CPU/memory while awake-idle and during turns, sleeping/active storage, wake latency and a few days of representative billing/model usage.
- Propose budgets/alerts from measurements; automatic idle destruction/Reset or unagreed hard spend cutoffs remain out of scope.

## Acceptance

- [ ] Document and apply policies without breaking real login, work, Preview/HMR and notification flows; include the selected backup when enabled.
- [ ] Prove code inside a Sprite cannot widen policy; do not claim policy hides readable Brain credentials.
- [ ] Record measurements, workload/duration and actual versus estimated bill; distinguish unobserved cold wake from warm timing.
- [ ] State remaining cost uncertainty and get agreement before implementing budget enforcement that interrupts work.

## References

[Map operating gaps](../map.md#not-yet-specified), [credentials](04-credentials-and-rebuild.md), [stack](25-control-plane-stack.md). If backup is not yet implemented, verify its policy in ticket 49 rather than assuming it works.

## Comments

- 2026-12-07: Was blocked by 45 (superseded by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)); notification cost now depends on [59](59-opencode-push-replaces-web-push.md).
