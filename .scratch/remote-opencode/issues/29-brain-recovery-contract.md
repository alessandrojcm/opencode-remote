# Settle optional backup and Brain move/rebuild contracts

Type: grilling
Status: claimed
Blocked by: none
Slice: E prerequisite
Spec: [§5, §9](../spec.md#5-customizations-secrets-and-recovery)

## Outcome

An agreed state-copy/adapter contract with explicit consistency and loss boundaries. Backup stays optional and off by default.

## Questions

- What state is covered beyond OpenCode's database: Project setups, mappings, Preview definitions, subscriptions and other product records?
- Which adapter(s), if any, should the initial product implement? What direct copy supports a Brain move with no adapter enabled?
- What are the flush/Task, retry, retention, restore validation and recovery-point expectations?
- How does a move fence writes and cut over without two active Brains? What is possible when the old Brain is gone?
- How are age keys transferred, Config repos recovered and live Sandboxes reattached safely?

## Acceptance

- [ ] Agree the adapter interface, initial supported copy/backup choice, coverage and restore/cutover procedure.
- [ ] Define disabled/missing/stale/failed-copy UI and refuse unsupported rebuild promises.
- [ ] Preserve manual old-Brain destruction and orphan reporting without automatic deletion.
- [ ] Record validation needed for the selected option, not an automatic investigation of every candidate.
- [ ] Update the spec with the User's decisions.

## References and limits

[Backup measurements and Turso Sync candidate](18-probe-litestream-to-tigris.md), [credentials/rebuild](04-credentials-and-rebuild.md). Litestream's gap is unexplained. Turso Sync is an unproven candidate, not a selected replacement or a request for a new probe. The parked multi-server design stays parked.
