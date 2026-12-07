# Implement the agreed optional Brain backup and move/rebuild flow

Type: task
Status: open
Blocked by: 29, 40, 43, 57
Slice: E
Spec: [§5, §10 E](../spec.md#5-customizations-secrets-and-recovery)

## Outcome

The Control plane can replace a Brain from the agreed copy source without assuming a backup exists or silently losing product records.

## Scope

- Implement only ticket 29's selected adapter/copy contract, off by default, and its coverage/consistency/Task/retry/retention rules.
- Add dedicated Worker orchestration for move/rebuild, bootstrap, verified restore and write-fenced cutover; it must work while OpenCode is unavailable.
- Transfer the age key from the old Brain for move or accept User input for rebuild; never persist it on Cloudflare.
- Recover Config repos, credentials, Project setups/mappings, Preview definitions and subscriptions as the contract specifies; report live Sandbox orphans without automatic deletion.
- Add progress/failure/source-freshness and old-Brain verification/destruction guidance in Settings.

## Acceptance

- [ ] Real move/rebuild retains the records covered by the contract and does not leave two writable active Brains.
- [ ] Disabled/missing/stale copy and failed restore paths refuse unsupported recovery and leave a healthy old Brain intact.
- [ ] Verify credential restoration, private Preview routing and notification subscriptions against the restored records.
- [ ] Old Brain destruction is a separate User action; keys never land in logs/Cloudflare storage.
- [ ] Selected adapter durability is demonstrated; do not ship unverified Litestream/Turso claims as guarantees.

## References

[Backup findings/candidates](18-probe-litestream-to-tigris.md), [rebuild decisions](04-credentials-and-rebuild.md). No mandatory adapter or Brain checkpoint rollback.

## Comments

- 2026-12-07: Was blocked by 45 (superseded by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)); move/rebuild orchestration becomes agent/command driven ([57](57-brain-operations-as-agent-tools.md)).
