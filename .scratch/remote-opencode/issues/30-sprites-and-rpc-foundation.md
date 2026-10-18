# Implement restricted Sprites integration and shared RPC foundations

Type: task
Status: resolved
Blocked by: 26
Slice: A
Spec: [§2, §8](../spec.md#2-architecture-and-ownership)

## Outcome

Shared Effect services and contracts that Brain and Worker can use without leaking management credentials into the browser or Sandbox.

## Scope

- Wrap documented `@fly/sprites` operations behind an Effect service with injected restricted credentials, typed errors and test doubles.
- Verify SDK operation on Node/workerd (Node supersedes Bun per ticket 26); supply the package-metadata bundler alias and Worker fetch-upgrade exec path.
- Establish shared `Rpc.Definition`/Effect Schema conventions and authenticated calls to `/srv/brain` with explicit Project arguments.
- Local token status/creation accounting is deferred until an authoritative usage source is available (User decision, 2026-10-18); replacement remains manual. Feature-specific RPC schemas belong to their feature tickets.

## Acceptance

- [x] Contract/service tests cover valid calls, invalid command input, name/prefix policy, upstream errors and credential redaction; SDK-typed results are trusted without duplicate schema validation (User decision, 2026-10-18).
- [x] Bundled code runs in workerd without package-file reads or unsupported WebSocket header assumptions.
- [x] Brain/Sandbox prefix separation is tested; no org token is introduced.
- [x] A live smoke test validates our required transport operations with an available credential; clean up its resources. Restricted-token enforcement itself is Fly's contract, not something this ticket re-tests (User decision, 2026-10-18).

## References

[Token findings](14-probe-sprites-tokens-and-connectors.md), [stack integration details](25-control-plane-stack.md). Do not reopen parked large-clone probing in ticket 17.

## Implementation

2026-10-18, on `task/30-sprites-rpc`, stacked above ticket 26's `ac-branch-1`.
The User completed review and authorised committing and closing the ticket.

- Added the `sprites/` workspace: injected `Redacted` credentials, a `Sprites`
  Effect service/layer, complete SDK-typed test doubles, data projections and safe
  errors. Creation forces private URL settings; named operations and list results
  enforce separate `brain-`/`sbx-` scopes. No token minting, org-token configuration,
  environment fallback or Sandbox credential injection was added.
- Worker build/test configs replace only the SDK metadata module. A pinned-version
  check guards shim drift. `openSpriteExec` uses an authenticated fetch upgrade,
  explicitly selects ArrayBuffer frames and closes with the Effect scope. Node
  exec remains the SDK path; Worker callers must use the scoped transport.
- Contracts export the pinned OpenCode `Rpc`, native Effect Schema conventions,
  `ProjectArgument` and `/srv/brain`. The Worker's server-side `BrainRpc` foundation
  uses the official Effect client and distinct Sprite Bearer/OpenCode `auth_token`
  authentication, disables redirect following and sanitises failures. No gateway
  route or feature RPC was exposed; allowlisting remains ticket 33.
- Local token accounting schemas/helper and their tests were removed after User
  review: external token usage and ambiguous creates would make a second ledger
  drift. Usage tracking is deferred until an authoritative source is available;
  do not persist guessed counts or display a guessed remaining allowance.
  Service failures remain redacted errors; replacement stays manual.

### Live evidence

The live smoke (now `sprites/test/live-smoke.ts`, run with
`mise exec -- fnox --no-daemon exec -- pnpm --filter @remote-opencode/sprites test:live`) passed SDK
create/get/exec on Node 26 and real REST/fetch-upgrade exec from the emitted
workerd bundle. `sbx-ticket30-7aeac93d` (initial Node-only probe) and
`sbx-ticket30-f2ddce6a` (combined probe) were destroyed in cleanup; the subsequent
fresh `sprite list` was empty. Two lifetime creations were consumed. No Cloudflare
deployment or existing Brain/Sandbox was changed. Credential values were neither
printed nor persisted in test artifacts. This checks our transport, not Fly's
restricted-token guarantees, per the User's scope correction.

### Review and limits

`mise exec -- pnpm run verify` is green: dependency/version checks, all workspace
builds and typechecks, all tests, and formatting/type-aware lint. A
second targeted lint-fix/format pass produced an identical working diff.

The code-review skill's build subagent was unavailable, so standards and spec
passes were performed directly against the uncommitted changes. Feature-specific
RPC/error schemas, Brain boot/registration, credential rotation UI and the
authenticated public gateway remain their respective delivery tickets.
Neither review axis retained an actionable finding; this is a self-review, not
an independent subagent review.

Upstream SDK 0.2.3 references sourcemaps it does not ship, producing Vite warnings;
the existing missing legacy fnox entries also warn. Neither was changed or hidden.

## Answer

Resolved after User review on 2026-10-18. Shared Sprites and RPC foundations are
implemented for Node/workerd. Review removed local token accounting and duplicate
SDK result validation, moved tests/helpers under `test/`, and added the local
`repo/require-test-directory` Oxlint rule plus agent policies. Final verification
covers 37 tests in 11 files, workspace builds/typechecks and formatting/type-aware
lint. The resource-creating live smoke remains opt-in; its successful probes and
cleanup are recorded above. No push or deployment is part of this closure.
