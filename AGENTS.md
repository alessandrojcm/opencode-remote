# OpenCode Durable Runners

Experiment: OpenCode V2 in a Cloudflare Durable Object (the Brain) driving throwaway Namespace Devboxes. No product code yet; the effort is being charted as a wayfinder map.

## Agent skills

- Issue tracker is local markdown under `.scratch/`. See [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).
- Domain glossary is `CONTEXT.md` at the repo root (single context); ADRs go in `docs/adr/` when needed.
- The active wayfinder map is `.scratch/durable-runners/map.md`; tickets are `.scratch/durable-runners/issues/NN-<slug>.md`.
- Research tickets run in parallel in git worktrees at `.worktrees/<slug>` (gitignored) on `research/<slug>` branches, writing `.scratch/durable-runners/research/<slug>.md`. Merge or cherry-pick the findings file to `main` when resolving the ticket.
- Spike code from `prototype`/`task` tickets goes on `spike/<name>` branches, never `main`.
- OpenCode V2 source is the `opencode` project reference (branch `v2`); the Durable Object entrypoint is `@opencode/sdk/workerd` (`packages/sdk/src/workerd.ts`, `packages/server/src/workerd.ts`).
