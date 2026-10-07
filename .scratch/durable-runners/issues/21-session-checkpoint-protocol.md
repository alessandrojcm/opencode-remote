# Session checkpoint protocol

Type: grilling
Status: open
Blocked by: 11
Map: [../map.md](../map.md)

## Question

How does a Session's work get safely checkpointed to GitHub? Ref naming (e.g. `opencode/<session>`), cadence (per turn, on idle, before destroy), commit authorship and message, handling of ignored files and push failures/conflicts, what happens on a forced hard-deadline kill, branch retention and cleanup, and the User-visible "last checkpointed commit" state.

## Comments

- Unblocked by [Devbox lifecycle policy](11-devbox-lifecycle-policy.md). Already decided there: a WIP commit and push is mandatory before every destroy (after the User-set idle time, on Session archive or delete, and on *Destroy now*) and before the forced stop at the hard deadline. A failed push never deletes the Devbox; it retries with backoff while stopped (about 1m, 5m, 15m, then hourly). The UI shows the last checkpoint commit. This ticket still owns ref naming, extra cadence (per turn?), authorship and message, ignored files, conflicts, and branch retention.
