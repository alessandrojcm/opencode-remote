# Scaffold the product monorepo and verification pipeline

Type: task
Status: resolved
Blocked by: none
Slice: A
Spec: [§8, §10 A](../spec.md#8-security-stack-and-releases)

## Outcome

A buildable Node/pnpm/Vite+ product skeleton with pinned dependencies and honest local/CI checks, without promoting spike code wholesale.

## Scope

- Scaffold the root pnpm workspace and `pwa/`, `worker/`, `brain/` and `contracts/` packages, including package manifests, TypeScript configuration, minimal entrypoints, SvelteKit static assets, Effect and shared test configuration.
- Wire root/package scripts, workspace imports, local environment examples without credentials, generated-output ignores and a short setup/development README. This is the project scaffold, not implementation of the product features.
- Pin OpenCode/client together, Effect alongside them, and Alchemy exactly. Check version alignment in CI.
- Verify SvelteKit under Vite 8/Rolldown, Worker tests under Vitest 5 and the Cloudflare Vite plugin under Vite+. Record actual commands and compatibility results.
- Set up build, typecheck, test, lint and formatting commands; use local test JWT keys, never auth-disabled mode.

## Acceptance

- [ ] A clean checkout installs from the lockfile and builds/typechecks/tests every package locally and in CI.
- [x] Minimal Svelte, Worker/workerd and Brain tests actually execute; placeholders/skips are not compatibility evidence.
- [x] CI rejects a deliberate OpenCode/client version mismatch (the CI command's failure path is tested locally).
- [x] Any incompatible agreed tooling is reported with evidence before choosing a replacement.

## References

[Stack decision](25-control-plane-stack.md). Domain/product behaviour is owned by later tickets; this ticket does not deploy production infrastructure.

## Implementation

2026-10-18: Scaffolded all four workspaces, mise-managed Node/Bun, pinned Vite+
and OpenCode/client/Effect/Alchemy, shared checks, signed local JWT fixtures and
GitHub Actions. Local verification passes, including a separate clean-directory
frozen install and twelve executing tests. Commands and integration details are
in [the compatibility record](../../../docs/toolchain-26.md).

The workflow has not run remotely (no push requested), so the combined local/CI
acceptance remains unchecked pending GitHub execution. This is a verification
limitation, not a claim that CI passed. No agreed tool was replaced. Product
features and deployment remain with their later tickets.

Runtime follow-up: the User chose Node for tooling and the Brain, with pnpm as
the package manager. Mise now pins Node/pnpm; the workspace/lockfile, CI, Brain
entry/build and test subprocesses follow that choice. An isolated authenticated
OpenCode-on-Node smoke test supplements the scaffold tests. The compatibility
record above describes the dependency approvals and Effect alignment fixes.

## Answer

Resolved 2026-10-18 at the User's request. The Node/pnpm product scaffold now
includes all four workspaces, exact dependency alignment checks, signed local
JWT fixtures, Vite+ build/typecheck/lint/format verification and GitHub Actions.
The PWA has shadcn-svelte (Vega/neutral), Tailwind 4 and Vitest Browser Mode with
Playwright Chromium instead of JSDOM. The suite executes 22 tests, including
real browser click/keyboard/disabled-state checks, workerd execution, an
authenticated embedded OpenCode-on-Node smoke and deliberate version-mismatch
rejection. See [the compatibility record](../../../docs/toolchain-26.md).

Local frozen-lockfile installation and full verification pass. GitHub-hosted CI
execution remains unverified until a push; closing this ticket does not turn
that unchecked acceptance item into evidence. No production resources were
deployed, and routed Brain/product behaviour remains in tickets 30 onward.
