# Implement approved Sandbox background keep-awake holds

Type: task
Status: open
Blocked by: 38
Slice: D
Spec: [§7](../spec.md#7-previews-and-background-jobs)

## Outcome

Explicit, bounded Sandbox holds keep unattended work awake without changing ordinary shell-process survival guarantees.

## Scope

- Implement hold records/ownership, purpose, duration, expiry, cancellation and release on associated job completion.
- Default background holds to one hour; every agent creation/extension asks approval, direct User actions need no second approval.
- Expose typed RPC/tool operations and active hold/expiry state; integrate Reset preflight warnings and interruption consent.
- Make hold ownership safe across Brain reconnect/restart and multiple concurrent jobs; keep Preview connection holds a distinct owner class.

## Acceptance

- [ ] A real Sandbox stays awake for an approved job and releases on completion/cancel/expiry.
- [ ] Expiry releases the hold without killing the job; UI/API reports that later sleep may interrupt it.
- [ ] Unauthorized agent extensions fail; lost jobs/restarts do not create unbounded orphan holds.
- [ ] Reset with active jobs needs explicit interruption choice and failed replacement builds leave old jobs alone.

## References

[Preview/background decisions](12-previews-and-background-jobs.md). UI controls are completed in ticket 43; Preview connection holds must not borrow the background approval model.

## Comments

- 2026-12-07: Under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md), hold approval and visibility happen in the agent/stock app rather than Control plane screens ([57](57-brain-operations-as-agent-tools.md)).
- 2026-12-10: [69](69-idle-sleep.md) made the Brain's fs agent connection idle-close (30 s), so
  Sandboxes now sleep about two minutes after the Brain last used them. A process detached from
  its ssh session no longer keeps its Sandbox awake through that connection; this ticket's
  explicit hold is now the only way to keep unattended work running. An open internal-network
  connection holds both ends, so a hold implemented as an open connection would also hold the
  Brain; the Sandbox's API keep-awake lease does not.
