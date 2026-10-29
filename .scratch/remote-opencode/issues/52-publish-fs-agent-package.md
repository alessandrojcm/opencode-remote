# Publish the fs agent as a pinned npm package

Type: task
Status: resolved
Blocked by: 31
Slice: A
Spec: [§8](../spec.md#8-security-stack-and-releases)

## Outcome

The fs agent is a published, self-contained npm package that the Brain pins to an exact version. Ticket 53 records why Sandboxes pull it rather than having the Brain upload it.

## Scope

- Move `brain/src/files/fs-agent.ts` and the pieces it needs (`local.ts`, the `SandboxFilesRpcs` contract) into their own workspace package. The Brain consumes the RPC contract from it rather than keeping a copy.
- Ship one bundled entry with zero runtime `dependencies`, so a Sandbox with only `node` and `npm` can run it.
- Add a protocol version constant beside `SandboxFilesRpcs`. The agent reports it at startup, before or outside the ndjson RPC stream.
- The Brain depends on the package at an exact version. That version, not a content hash, is the install identity.
- Decide public versus private publication. Public is recommended: the package contains no secrets, and private would put a registry credential on every Sandbox.
- Add a publish step that runs before any Brain release pinning a new version. Line it up with tickets 28 and 47 rather than building a separate release pipeline.

## Acceptance

- [x] `npm pack` output installs and runs on a clean machine with only `node`/`npm`, and serves `SandboxFilesRpcs` on stdio. Proven with an isolated temporary npm install on the development machine.
- [x] The Brain's existing file contract tests pass against the packaged agent.
- [x] CI rejects a Brain that pins an fs agent version which isn't published, or doesn't match the workspace package.
- [x] Publication choice and credentials recorded; no registry token on Sandboxes unless publication is private.

## References

[ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), [release contract](28-brain-release-contract.md), [release pipeline](47-release-pipeline-and-emergency-rollback.md).

## Comments

### 2026-10-28 — Publication and versioning decisions

The User approved public publication under their npm username `alessandrojcm`:
`@alessandrojcm/remote-opencode-fs-agent`. They requested CI and versioning as part
of this ticket. Implementation uses Changesets for explicit semver release PRs
and a separate Alchemy Action stack for npm publication; it does not select the
Brain release/recovery contract from tickets 28/47. The private GitHub repository
remains private; GitHub OIDC avoids npm tokens on Sandboxes and in CI, but cannot
generate npm provenance from this private repository.

Actual publication requires owner npm login/initial publication and a trusted
publisher for `alessandrojcm/opencode-durable-objects`, workflow
`fs-agent-release.yml`. The local npm identity was unauthenticated at task start.
See [release setup](../../../docs/fs-agent-releases.md).

### 2026-10-28 — Local implementation verified; publication remains blocked

The new workspace owns the filesystem implementation, RPC contract and protocol
constant. Its CLI bundles all dependencies, reports protocol 1 on stderr, leaves
stdout as ndjson RPC and exits on stdin EOF. The installed executable is tested
through npm's generated bin link, without an installed Effect peer. Existing
Brain import paths re-export the package's single contract; its dependency is
exactly `workspace:0.1.0`. Dogfood runtime staging now carries the emitted package
alongside the Brain; no live dogfood resources were changed.

Changesets 3 opens semver release PRs and a version step updates the private
Brain pin/lockfile without versioning the Brain. The separate Alchemy Action
publishes through npm, checks immutable tarball integrity and accepts only an
identical existing version on retry. Only the publish CI job gets npm OIDC;
product verification runs first in a separate job. The release guard rejects an
unpublished version, a drifting Brain pin and different bytes at an existing
version. Release candidates remain locally testable before publication; ticket
47 must place the registry guard before any actual Brain release.

Verification: frozen installation and `mise exec -- pnpm run verify` pass, with
428 passing tests and three pre-existing skips, including the existing Brain
file contracts and isolated package install/RPC test. Local tests exercise a
real Changesets patch bump, pin preservation, registry failures/integrity and a
side-effect-free Alchemy plan. The actual Alchemy plan contains exactly one
Action and no Cloudflare resources. Changesets' publish plan lists only the fs
agent. Existing PWA chunk-size/npm config warnings are unchanged.

The explicit `pnpm run fs-agent:check-published` gate fails as intended:
`@alessandrojcm/remote-opencode-fs-agent@0.1.0 is not published; release it first`.
The package is not published, npm trust is not configured, and the GitHub
workflow has not been pushed/run. The last two acceptance items therefore remain
unchecked; this ticket stays claimed, not resolved. No production deployment,
real-Sprite acceptance or ticket 53 registry install/launch switch is claimed.

### 2026-10-28 — Publication setup follow-up

The User authenticated npm as `alessandrojcm` and authorized merging the product
stack to activate the new release workflow. All version-control operations use
GitButler. GitHub Actions may now create/approve release PRs; the repository's
default workflow permission remains read-only. Native stacked PRs reject GitHub
auto-merge, so whole-stack integration needs GitButler's merge operation rather
than a GitHub API workaround.

The initial Alchemy publish reproduced npm `EOTP`: npm login does not satisfy
the separate publish/browser approval, and captured child stdio prevented the
interactive handoff. A direct PTY publish exposed the browser challenge, but it
expired before completion; publication/trusted-publisher setup is still pending.

Reviewing the earlier failed GitHub verification found the workflow installed
only Node/pnpm while `lint:effect` needs the pinned structural-search CLI and
Secret tests need fnox. The shared verify job and new release verify/version
jobs now install both tools. A three-case configuration regression failed on the
old setup and passes with the correction; no product runtime behavior was changed.

The publisher now inherits terminal stdio and reports a tagged publication error;
its subprocess regression exercises real PTY streams and a nonzero npm exit.
Fresh product verification passes 432 tests with the same three existing skips,
plus build/typecheck/lint/format checks. The GitButler CLI required its vendored
guide to be refreshed from 0.22.3 to 0.23.0; that documentation update is kept in
a separate commit from the product changes.

Initial publication of `0.1.0` succeeded after the User's browser approval. npm
accepted the tarball with shasum `e019b9e4fda2eebb5b26f885ae299236910ebfd4` and
reported asynchronous processing before public availability; the registry guard
remains authoritative until those exact bytes are visible.

PR 8 carries the package/release work above the existing product stack. Its first
Linux run (40721240593) exposed two further prerequisites: mise's Packslip fnox
backend installed a skill artifact rather than the CLI, and an existing rsync
failure test depended on BSD rsync reading a mode-000 same-disk file. The User
explicitly authorized correcting that test fixture. The fnox selection is now
pinned to the verified 1.40.0 CLI archive through the GitHub backend, with
verification/provenance checks retained; the transport test uses a controlled
copy-process failure without changing production behavior or skipping coverage.

The public registry now serves `0.1.0`, and its tarball integrity matches the
workspace artifact exactly. A bounded, cache-bypassing visibility wait handles
npm's asynchronous processing without retrying authentication errors or ignoring
integrity failures. Trusted-publisher configuration uses a separate owner MFA
approval; that step and the Linux CI rerun remain pending at this point.

### 2026-10-28 — Remaining Linux stdin failure diagnosed

Run 40725546451 installed and executed fnox 1.40.0 successfully, and the portable
rsync regression passed. Seven existing Secret tests still failed. A local Linux
container reproduced the actual `FnoxAge` Layer failure, without using live
Sprites or credentials: Node supplies a Unix socket as child stdin, while fnox's
`--from-file /dev/stdin` reopens it and Linux returns `ENXIO`. This differs from
macOS and from a shell pipeline, which supplies an actual FIFO.

A synthetic real-fnox probe failed with the original invocation and passed with
a static shell pipe bridge, including exact trailing-newline decryption. The User
explicitly approved correcting this production Brain transport and adding a
regression, preserving the no-plaintext-file and no-secret-in-argv boundaries.
The product stack remains unmerged until the corrected Linux checks pass. npm
trust approval expired again; setup is not claimed complete.

The corrected `FnoxAge` Layer passes the same local Linux harness that failed
before the change: empty values, trailing newlines and shell-looking text all
decrypt byte-for-byte. The portable real-fnox regression requires a FIFO stdin
and a command path containing spaces, and retains the existing argv secrecy and
stderr-redaction checks. Targeted Brain tests, build, typecheck, lint and repeated
format checks pass; full product verification and fresh GitHub CI follow.

### 2026-10-28 — Product stack merged; main workflows green

The User-approved seven-branch product stack landed on `main` at `da81bc6` through
GitButler after both push (40729156474) and PR (40729167947) Linux checks passed.
Linux verification passed 438 tests with one existing skip; local macOS
verification passed 436 tests with three existing platform-dependent skips.
Build, typecheck, lint and formatting passed in both environments.

On `main`, product verification (40730028244) and the fs agent release workflow
(40730028496) both passed. The latter found nothing to publish and confirmed that
the Linux-built workspace artifact exactly matches public npm `0.1.0`. Its
publish job correctly did not run: this is not proof of OIDC publication. No
Cloudflare or Sprite deployment was performed.

Ticket 52 remains claimed pending owner npm trusted-publisher setup and the first
successful OIDC publication. The future Brain deployment gate remains an
integration requirement for ticket 47, as documented above; no Brain deployment
pipeline or ticket 53 registry installation switch is claimed here.

The User completed a fresh npm browser approval. CLI confirmation is still
pending. A documentation-only patch Changeset prepares the first CI publication
without changing the agent runtime or protocol. Its initial local verification
hit an unrelated PWA service-worker control timeout after reload; unchanged PWA
tests and full product verification then passed (436 tests, three existing
skips). No timeout or test behavior was modified to obtain green.

### 2026-10-28 — First OIDC attempt reached publication but failed authentication

PR 9's documentation Changeset passed both Linux checks and was merged. The
version workflow (40779650890) generated release PR 10, correctly updating only
the public agent to `0.1.1`, the Brain's exact pin, its lockfile and changelog.
Its version script passed all 438 applicable Linux tests; local verification of
the generated release passed 436 tests with three existing skips.

After repeated CLI approval completion `E404`s, the User saved the trusted
publisher through npm's package settings. PR 10 was merged at `37b994a`. The
actual publish run 40783209035 passed full verification but npm returned
`ENEEDAUTH`; no `0.1.1` publication is claimed. npm suppresses the distinguishing
OIDC exchange failure by default. A failure-only, credential-safe diagnostic
step is being added to separate missing request credentials from registry
rejection without printing tokens, request URLs or raw npm debug logs.

### 2026-10-29 — OIDC publication succeeded; artifact dropped the bin mode

The diagnostics on run 40785298594 showed GitHub OIDC credentials present and a
404 from npm's token exchange: the package had no trusted publisher. The User
created one from the CLI (`npm trust github … --file fs-agent-release.yml
--repo alessandrojcm/opencode-durable-objects --allow-publish`), and rerunning the
failed job published `0.1.1` through OIDC, followed by a passing in-job
`fs-agent:check-published`.

A fresh local build still failed that check with different bytes. The contents
match, but `dist/fs-agent.mjs` is `0644` in `0.1.1` and `0755` in fresh builds
and in `0.1.0`: `actions/upload-artifact` drops file modes between the verify and
publish jobs. Every later no-release push to `main` would therefore fail the
check against the immutable `0.1.1`. The workflow now carries `dist` as a tar,
packing refuses a non-executable `bin` entry, and a patch Changeset releases
`0.1.2`. Branch `task/52-bin-mode` is stacked on `fix-keepalive`; it has not been
pushed. The remaining acceptance item closes once `0.1.2` is published by CI and a
subsequent no-release `main` run passes the check.

### 2026-10-29 — Resolved: 0.1.2 published through OIDC

PRs 12–13 landed on `main` through GitButler. Release PR 15 bumped only the agent
to `0.1.2` and the Brain pin; its merge ran release run 40869299230, whose verify
and OIDC publish jobs passed and whose in-job check confirmed the published bytes.
`0.1.2` is `latest` on npm with an executable bin. A fresh macOS build passes
`fs-agent:check-published`, and a manual no-release run (40870300748) passed the
same gate on Linux. `0.1.1` remains published with a `0644` bin; npm sets bin
modes on install, so it is left in place. Brain release gating stays with ticket 47.
