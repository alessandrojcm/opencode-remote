# Persisting uncommitted Devbox work

Type: research
Status: resolved
Blocked by: none
Research: branch `research/devbox-workspace-persistence`, findings at `.scratch/durable-runners/research/devbox-workspace-persistence.md` on that branch
Map: [../map.md](../map.md)

## Question

When a Devbox is destroyed on idle timeout, what happens to uncommitted changes, untracked files, and caches (dependencies, build outputs), and how can a rebuilt Devbox resume them? Investigate Namespace persistent volumes, caches, and snapshots; syncing a workspace to R2 or Cloudflare Artifacts; and git-native options (WIP commits on a session branch, `git stash` pushed to a ref). Compare restore time, cost, and complexity.

## Answer

Deleting a Devbox wipes its storage. Namespace's ordinary idle **stop** keeps the filesystem and restarts on the next operation; only *ephemeral* Devboxes delete on stop. Persistent-volume reattachment to a new Devbox isn't documented (unverified). Cache Volumes are best-effort and only fit rebuildable dependency/build caches. For throwaway Devboxes, the authoritative resume mechanism is a Session-owned WIP branch on GitHub: `git add -A && git commit && git push` before destruction, then rebuild from that ref. A pushed stash ref is possible but worse. R2 archives preserve ignored files but add a lot of machinery. Artifacts is a second Git remote (beta) and isn't needed while GitHub is the source of truth. Full findings: [research/devbox-workspace-persistence.md](../research/devbox-workspace-persistence.md).

## Comments

- Graduated: [Session checkpoint protocol](21-session-checkpoint-protocol.md).
- Decision surfaced for [Devbox lifecycle policy](11-devbox-lifecycle-policy.md): idle *stop* (keeps files, cheap restart) vs idle *destroy* (fully throwaway, requires a successful checkpoint first).
