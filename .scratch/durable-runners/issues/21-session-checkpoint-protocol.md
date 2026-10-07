# Session checkpoint protocol

Type: grilling
Status: open
Blocked by: 11
Map: [../map.md](../map.md)

## Question

How does a Session's work get safely checkpointed to GitHub? Ref naming (e.g. `opencode/<session>`), cadence (per turn, on idle, before destroy), commit authorship and message, handling of ignored files and push failures/conflicts, what happens on a forced hard-deadline kill, branch retention and cleanup, and the User-visible "last checkpointed commit" state.

## Comments

- Unblocked by [Devbox lifecycle policy](11-devbox-lifecycle-policy.md). Already decided there: a WIP commit and push is mandatory before every destroy (after the User-set idle time, on Session archive or delete, and on *Destroy now*) and before the forced stop at the hard deadline. A failed push never deletes the Devbox; it retries with backoff while stopped (about 1m, 5m, 15m, then hourly). The UI shows the last checkpoint commit. This ticket still owns ref naming, extra cadence (per turn?), authorship and message, ignored files, conflicts, and branch retention.
- From [Credential storage and injection](13-credential-storage-and-injection.md): the Devbox holds no GitHub token. Every fetch and push goes through the edge Worker's [Session-branch Git proxy](29-session-branch-git-proxy.md), which accepts ref updates only to the Session branch. Ref naming here sets what that branch is. Expiry and refresh of the Devbox's capability token must cover checkpoint retries while the Devbox is stopped.
- From [Session-branch Git proxy](29-session-branch-git-proxy.md): one push is capped by the Cloudflare plan's inbound body limit (100 MB on Free/Pro). Decide what a checkpoint does when the WIP pack is bigger (e.g. split commits, exclude large files, or fail visibly). The Brain records the expected remote ref and the last commit SHA acknowledged.
- From [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): each checkpoint also pushes the Session's snapshot refs (`refs/opencode/snapshots/*`) to the Session's Cloudflare Artifacts repo, using a short-lived repo-scoped token, and a rebuild fetches them. Decide the ordering and failure handling relative to the GitHub WIP push (is a checkpoint complete if one of the two fails?).
