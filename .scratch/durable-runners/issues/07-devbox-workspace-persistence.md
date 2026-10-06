# Persisting uncommitted Devbox work

Type: research
Status: open
Blocked by: none
Research: branch `research/devbox-workspace-persistence`, findings at `.scratch/durable-runners/research/devbox-workspace-persistence.md` on that branch
Map: [../map.md](../map.md)

## Question

When a Devbox is destroyed on idle timeout, what happens to uncommitted changes, untracked files, and caches (dependencies, build outputs), and how can a rebuilt Devbox resume them? Investigate Namespace persistent volumes, caches, and snapshots; syncing a workspace to R2 or Cloudflare Artifacts; and git-native options (WIP commits on a session branch, `git stash` pushed to a ref). Compare restore time, cost, and complexity.
