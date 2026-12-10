# Deploy the dogfood Brain from CI on every merge to main

Type: task
Status: open
Blocked by: None
Spec: [§8](../spec.md#8-security-stack-and-releases)

## Outcome

Every verified push to `main` deploys the dogfood Brain runtime (`brain-dogfood` in
`alessandro-cuppari-sprites-2`) without anyone running `dogfood:deploy` from a Mac. A release that
fails its checks is rolled back to the one it replaced, and the run fails loudly.

This is an interim pipeline, chosen as the small version. Tickets
[28](28-brain-release-contract.md) (the release contract) and
[47](47-release-pipeline-and-emergency-rollback.md) (the full release pipeline) stay open.

## Design

`.github/workflows/deploy-dogfood.yml`:

- **Triggers.** `workflow_run` after `Verify product scaffold` (`check.yml`) completes on `main`,
  plus `workflow_dispatch`. The gate job requires `conclusion == 'success'`, `event == 'push'`,
  `head_branch == 'main'` and the head repository to be this one, so a pull request's check never
  deploys. There is no `pull_request` trigger. The job checks out exactly
  `workflow_run.head_sha`, and only while it is still `main`'s head: an older commit whose check
  finished late is skipped instead of replacing a newer release.
- **Environment and serialization.** Both jobs run in `sprites-admin`, whose deployment branches
  are limited to `main`. `concurrency: deploy-dogfood` with `cancel-in-progress: false`
  serializes deploys, so a newer one waits and none is cancelled mid-activation. (GitHub keeps one
  pending run per group, so a burst deploys only its newest commit.)
- **Skips until configured.** As in the token-rotation workflow, a gate job inside the
  environment reports whether `SPRITES_BRAIN`, `DOGFOOD_ORG` and `DOGFOOD_OWNER` are set.
- **No repeated verify.** `check.yml` already verified the exact commit, so the deploy only builds.
- **Least privilege.** The root token is used in two steps only. `sprites-tokens.ts mint deploy`
  mints a 30-minute child (`SPRITES_DEPLOY_TOKEN_MINUTES`) scoped to `brain-dogfood` with
  `read, exec, fs, proxy`. Those cover the URL lookup, `sprite exec`, `sprite file push` and
  `/healthz` through the private URL. The deploy doesn't touch `sbx-dogfood`, and the token can't:
  it has no `create` or `destroy`, and no other Sprite. The token goes into a new 0600 file under
  `$RUNNER_TEMP`, never into an env var, output or log, and is masked with `::add-mask::`.
  `revoke deploy` runs last under `if: always()`: it revokes the token, confirms `tokens/self`
  refuses it and removes the file. The Brain's internal `sbx-` token and the relay token are
  unchanged.
- **Headless.** The runner installs the Sprites CLI pinned by version (`2026-09-02`) and sha256.
  The CLI acts with `SPRITE_TOKEN`, which `dogfood.ts` sets from `SPRITES_DEPLOY_TOKEN_FILE`; there
  is no `sprite login`, keychain or fnox.
- **Ownership.** CI has no `.dogfood/sprites-2/state.json`. `deploy` and `rollback` take the nonce
  from `DOGFOOD_OWNER` (an environment secret) and still require the Brain's remote marker
  (`~/.config/remote-opencode-dogfood/owner`) to equal it. Locally, the state file is used as before;
  if both are set, they must agree.
- **fs agent ordering.** The `fs-agent:check-published` gate always runs, before anything reaches
  the Brain. A merge of the Changesets release PR bumps the pin, and `fs-agent-release.yml`
  publishes it alongside this run. With `FS_AGENT_PUBLISH_WAIT_MINUTES=30` the gate waits (a check
  every 30 s) for the version to appear, instead of racing the publication. Only "not published
  yet" is waited for: different published bytes or a registry error still fail at once. Polling
  was chosen over a second `workflow_run` trigger on the release workflow because most merges don't
  publish, and joining two triggers would need its own dedupe.
- **Health and rollback.**
  - `dogfood.ts deploy` checks the remote marker, then activates the release (import check first, as
    before), restarts the Brain and runs `dogfood:verify`. That check covers authenticated
    `/api/info` readiness, a routed read, a routed shell and pinned-key Sandbox SSH.
  - `sprites-tokens.ts health` then checks `/healthz` through the private URL with the deploy token,
    making 12 attempts 10 s apart to allow for a cold wake.
  - On any failure after the deploy step started, `dogfood.ts rollback <digest>` runs. It acts only
    while the failed release (its digest, computed before the deploy) is the active one, so a deploy
    that failed before activation leaves the Brain alone. It reactivates the release recorded in
    `~/remote-opencode-runtime.previous`, swaps the two links and restarts the Brain. `verify` and
    `health` then run again, and the job fails with an `::error::` either way.
- **Release retention.** Releases were already kept under `~/remote-opencode-releases/<digest>`.
  Activation now also records the release it replaced in `~/remote-opencode-runtime.previous` (not
  when it reactivates the same release). A second rollback undoes the first.

## Limits

- Rollback restores code only. The Brain's database is not versioned with releases, so a
  migration may not run backwards. `start-brain.sh` is pushed per deploy rather than kept per
  release, so it isn't restored either.
- The child's diagnostics go to `.dogfood/logs/` on the runner and aren't uploaded, because they can
  contain private output. A failed run shows only the step and its exit.
- Releases that predate this change have no `.previous` record, so the first CI deploy can't roll
  back past them. The record on the dogfood Brain was seeded once during the live check below.
- **Worker deploys remain manual** (`infra:deploy` from the operator's machine), as does the
  Sandbox: its checkout, toolchain, routes and credentials are untouched.
- The deploy runs whatever `main` holds; it doesn't wait for an active turn to finish, which is
  ticket 47's drain question.

## Acceptance

- [x] Workflow gating is tested (`tooling/test/deploy-workflow.test.ts`): `main` only, the
  environment, no PR trigger, the exact SHA, concurrency, root token only for mint/revoke,
  revocation always last, the fs agent gate before the deploy, rollback, and the pinned CLI.
- [x] `rollback`, `digest`, `ownedState`, deploy-token selection, previous-release recording,
  `mint/revoke deploy`, `health` retries and the publication wait have unit tests.
- [x] `mise exec -- pnpm run verify` passes.
- [x] Live check through the CI code path (see Comments).
- [ ] The orchestrator sets `DOGFOOD_ORG` (variable) and `DOGFOOD_OWNER` (secret) in
  `sprites-admin`; then the first `main` merge deploys.

## References

[28](28-brain-release-contract.md), [47](47-release-pipeline-and-emergency-rollback.md),
[64](64-sprites-2-scoped-tokens.md), [67](67-dogfood-on-sprites-2.md),
[dogfood README](../../../tooling/dogfood/README.md#ci-deploys),
[infra README](../../../infra/README.md#sprites-2-tokens).

## Comments

- 2026-12-10: Live check against the real Brain, run from the Mac through the CI code path. The
  deploy commands got only explicit env inputs (an empty `HOME`, so no `sprite` login, keychain or
  fnox), a minted 30-minute deploy token in a 0600 file, and `DOGFOOD_OWNER`.
  - Before: `ec0eba0d…` was active, `/healthz` returned ok, and `dogfood:verify` passed. The deploy
    token was refused for exec on `sbx-dogfood`.
  - `.previous` was seeded once to the retained `a6f93e93…`.
  - `rollback ec0eba0d…` switched to `a6f93e93…`, and health and verify passed.
  - `deploy` reactivated `ec0eba0d…` and recorded `a6f93e93…` as previous; health passed.
  - `rollback` with a never-activated digest left the Brain unchanged.
  - Rolling back and then forward again ended on `ec0eba0d…` with health and verify passing.
  - `revoke deploy` revoked the token, confirmed `tokens/self` refused it, and removed the file.
  - The fs agent gate failed, as expected: `0.3.0 is published with different bytes` (the
    TypeScript 7 rebuild; the 0.3.1 changeset is unpublished). The runtime `.mjs` files are
    byte-identical to the published 0.3.0; only `index.d.mts` declaration order and the
    `typescript` devDependency differ. So for this local check only, the final step
    (`node tooling/dogfood.ts deploy`) was run without the gate. The CI workflow can't skip it.
