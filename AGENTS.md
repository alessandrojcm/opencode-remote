# OpenCode Durable Runners

Experiment: OpenCode V2 in a Cloudflare Durable Object (the Brain) driving throwaway Namespace Devboxes. No product code yet; the effort is being charted as a wayfinder map.

## Agent skills

- Issue tracker is local markdown under `.scratch/`. See [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).
- Domain glossary is `CONTEXT.md` at the repo root (single context); ADRs go in `docs/adr/` when needed.
- The active wayfinder map is `.scratch/durable-runners/map.md`; tickets are `.scratch/durable-runners/issues/NN-<slug>.md`.
- Research tickets run in parallel in git worktrees at `.worktrees/<slug>` (gitignored) on `research/<slug>` branches, writing `.scratch/durable-runners/research/<slug>.md`. Merge or cherry-pick the findings file to `main` when resolving the ticket.
- Spike code from `prototype`/`task` tickets goes on `spike/<name>` branches, never `main`.
- OpenCode V2 source is the `opencode` project reference (branch `v2`); the Durable Object entrypoint is `@opencode/sdk/workerd` (`packages/sdk/src/workerd.ts`, `packages/server/src/workerd.ts`).
- The Brain-to-Devbox throwaway spike uses `mise exec -- pnpm typecheck` and `mise exec -- pnpm build` (`wrangler deploy --dry-run`) for verification. Its local DO health smoke test is `GET /health` through `wrangler dev --local`.
- Run the scoped Namespace Devbox probe as `mise exec -- fnox exec -- pnpm probe:namespace`; it reads `NSC_TOKEN` only through fnox and deletes its labelled Devbox in `finally`. `mise exec -- pnpm probe:namespace:browser` instead uses local `devbox login` browser credentials.
- Namespace SDK v1.4.0 command execution uses Node HTTP/2 over the Devbox gateway, which is not functional in Cloudflare workerd. Do not treat the Node probe as an end-to-end Brain integration; follow the transport decision ticket before attempting one.
- The throwaway `spike/self-written-plugin` branch adds `@cloudflare/worker-bundler`, `@opencode/plugin`, and `effect` to exercise a Worker Loader bridge. Run its local Dynamic Worker harness via `mise exec -- pnpm dev` and the documented `/spike/*` calls in `SPIKE.md`; set `SPIKE_TOKEN` before any deploy because it accepts plugin source. Its native Bun Container probe needs a Docker-compatible daemon even for `pnpm build`; deploy DO-class changes with `--durable-objects-code-update-mode immediate` so a live DO does not retain the old implementation.
- On `spike/self-written-plugin`, `pnpm build:facet` (run automatically by `dev`, `build` and `typecheck`) bundles `src/brain-facet.ts` (OpenCode workerd + the facet class) into the gitignored `src/generated/brain-facet.txt`, which the `BrainSupervisor` DO hands to Worker Loader as text. Facet endpoints are under `/spike/facet/*` (see `SPIKE.md`). Facets cannot set alarms, so timers belong in the supervisor.
