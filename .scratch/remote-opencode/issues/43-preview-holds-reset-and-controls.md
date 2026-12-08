# Complete Preview connection holds, Reset routing and PWA controls

Type: task
Status: open
Blocked by: 41, 42, 57
Slice: D
Spec: [§7, §10 D](../spec.md#7-previews-and-background-jobs)

## Outcome

Previews remain awake for active use, recover safely from lost clients and retain their stable identity through Reset.

## Scope

- Track active HTTP streams/WebSockets with explicit Sandbox holds; release thirty seconds after the last closes and reclaim lost-client/relay ownership.
- Complete cold-start/service recovery, Reset connector/origin switching and preserved definitions without carrying arbitrary processes forward.
- Add Project Preview start/stop/remove links and hold-purpose/expiry/cancel controls; warn/require consent before interrupting active jobs.
- Test human Access Sign-in and real browser HMR/API interactions, including cross-Preview CORS behaviour rather than only service-token transport.

## Acceptance

- [ ] Sustained HTTP/WebSockets hold the Sandbox; last-close grace, reconnect, relay crash and lost-client cleanup do not leak holds.
- [ ] Idle pages may sleep and their next request wakes; Tunnel sockets alone are never treated as a hold.
- [ ] Reset retains URL/definition, routes only the ready replacement and never mixes Working copies; failed builds preserve the old jobs/origin.
- [ ] Stop/Start/failure and cold startup are verified on deployed resources with readable UI status.
- [ ] Browser tests record human Sign-in and HMR evidence; any cross-origin restrictions are documented honestly.

## References

[Production verification boundary](12-previews-and-background-jobs.md), [probe](../research/cloudflared-previews.md). Bounded probe exec holds are not the implementation.

## Comments

- 2026-12-07: Was blocked by 39 (superseded by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)); Preview controls become agent tools ([57](57-brain-operations-as-agent-tools.md)).
