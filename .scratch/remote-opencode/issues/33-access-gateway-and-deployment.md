# Build and deploy the Access-protected Worker gateway

Type: task
Status: open
Blocked by: 30, 32
Slice: B
Spec: [§8, §10 B](../spec.md#8-security-stack-and-releases)

## Outcome

A deployed, deny-by-default gateway serving the public static shell while protecting Brain API access.

## Scope

- Provision Worker/assets, chosen custom domain and Access through pinned Alchemy: User-only GitHub identity, PIN backup, one-month sessions and `workers.dev` disabled.
- Verify JWT signature/issuer/audience for protected requests. Keep shell/login-callback boundaries explicit; local tests use real verification with a test key.
- Relay `/api/oc` and named `/srv/brain` RPC through a hand-written allowlist; preserve SSE streaming and bridge Pty WebSockets with plain fetch.
- Keep Sprites bearer and OpenCode password server-side, with URL/log redaction and deliberate entries for later feature methods.

## Acceptance

- [ ] Invalid, expired, wrong-audience and missing JWTs fail; expiry yields 401 for PWA fetches rather than streamed login HTML.
- [ ] Unknown routes/RPC methods, arbitrary Brain exec and Access bypass paths are denied.
- [ ] Live SSE, Project shell/Pty and reconnect after a transient Brain restart work through the gateway.
- [ ] Alchemy resources work on the real zone; public shell caches contain no private data or credentials.
- [ ] Document provisioning inputs and production/local commands without introducing a staging environment.

## References

[Proxy probe](05-worker-to-sprite-proxy.md), [Sign-in](06-pwa-sign-in-and-api-contract.md), [stack](25-control-plane-stack.md). Final CI release/rollback is ticket 47; this ticket supplies the initial deployment path.

## Comments

- 2026-10-20: The Effect conformance of `worker/src/index.ts` (ticket 50 had handed it here) moved to [ticket 51](51-worker-effect-conformance.md), so `verify` doesn't wait on this ticket. Build the gateway on ticket 51's Effect handler.
- 2026-10-21: The User selected `opencode.alessandrojcm.dev` and asked for provisioning credentials to be listed at handover. Runtime and production-only Alchemy declarations are implemented locally; no Cloudflare or Sprite resources were provisioned. This ticket remains open for real-zone/Access and live-Sprite acceptance.

## Implementation handover

- The Worker verifies Access RS256 signatures/issuer/audience/required expiry; local test keys are accepted only in explicit loopback development. The public shell stays separate from API/auth/OAuth boundaries; expired assertions return non-cacheable 401 responses, not login HTML.
- The relay uses a hand-written route/body/query policy. The private `brain.gateway/authorize` RPC checks the Brain's actual Sandbox routes and a Session's authoritative Location. Shell/Pty cwd overrides, Brain terminals, arbitrary RPC/admin paths, file traversal and out-of-Working-copy prompt attachment URIs are refused. `brain.task/holds` is the one deliberate browser-callable Brain method, fixed to `/srv/brain`.
- SSE streams and cancels its upstream body; Pty upgrades use native fetch and preserve text/binary/close frames. Routed transient Pty metadata reports its logical Working copy cwd while the SSH launcher still runs from the Brain home. Local transport/Brain-harness evidence is not real-Sprite proof.
- Alchemy owns the Worker/assets/custom domain, reusable owner-only GitHub/PIN policies, one path-specific Access app and one-month app/global lifetimes. `workers.dev` and version preview URLs are disabled. Deployment commands and inputs are in [infra/README.md](../../../infra/README.md).
- Automatic URL traces/invocation logs are disabled because `auth_token` carries the OpenCode password. The pinned Alchemy IdP provider keeps its OAuth secret in private deployment props/state; detailed plans must be treated as secret-bearing. beta.83 cannot plan `allowedIdps` from IdP outputs, so chooser visibility remains unmanaged while policies still require the exact owner email and corresponding GitHub/PIN login-method ID.
- Code review: Standards reported no actionable findings; Spec found a prompt-attachment Brain-read bypass. It was verified against pinned OpenCode, fixed and regression-tested; the Spec re-review confirmed that finding closed.
- Verification: `mise exec -- pnpm run verify` passed (all workspace builds, typechecks, Effect-rule tests, 31 test files / 255 passing tests, and formatting/lint). Three existing platform-gated cases remain skipped: two Linux/procfs Service-wrapper tests on macOS and the Node-only Sprites SDK exec case in workerd. No new skipped tests were added. A second lint-fix/format pass was unchanged. Independent Brain plugin pack builds emit one file per plugin, without shared host chunks. The installed Sprites package's missing source-map warnings were noticed and left alone.

### Still required before resolution

1. Authorize Cloudflare/Alchemy with the required Access scopes; the account and zone have already been discovered through the CLI (below). Read the current Access team domain/display name, confirm the exact allowed email, and register/reuse a GitHub OAuth App whose credentials are stored through fnox (callback at the Access team).
2. Select the private Brain URL and confirm the existing Sprite token is appropriately restricted for it; the Brain password now resolves through fnox. The Brain must run the updated emitted server and gateway plugin with `/srv/brain` as its Control plane Location, plus a provisioned Project/Sandbox. The local password is not a claim that a running Brain has been configured.
3. Inspect the real Alchemy plan before applying shared Organization/PIN settings. Prove the real-zone resources, owner-only GitHub and PIN sign-in, fetch expiry behavior, private-data-free shell caches and disabled bypass URLs.
4. Prove live SSE, Project shell/Pty and reconnect/authoritative refetch after a real Brain restart through the deployed gateway. Neither local echo WebSockets nor fake SSH count as that acceptance evidence.

### Opus review follow-up (2026-10-22)

- Added explicit Project shell list/get/output/remove routes. Existing shell handles must report the selected Working copy cwd before output or termination is exposed; list filters Brain/unrelated handles. Shell output paging is validated with the pinned codec.
- Continued Session lists decode the pinned `Session.ListCursor` and require its directory variant to match the authorized directory. Unscoped, Project-only and other-directory cursors cannot override the gateway's filter.
- Access public keys have an issuer-separated, bounded value-only cache in an Effect Layer provided at the isolate's router layer, not in the per-request verifier. Only completed keys and refresh-claim timestamps survive requests; no pending promise, fiber or I/O object is shared. Assertions and authorization decisions are never cached. Keys expire after an hour; cold-fetch failures are not stored. Unknown key IDs use an atomic refresh claim with a one-minute cooldown for failed attempts, request-local bounded waits, cancellation recovery and a ten-second claim lapse. Concurrent cold misses fetch independently in their own requests.
- Shared directory/Sprite-origin predicates live in contracts; the Brain retains dynamic route/Session/data-directory policy. Relay operations use explicit descriptors and named parameters, with focused Effect helpers and common credential/error handling. The unused public-origin binding was removed.
- The account-wide PIN provider is unnamed (preserves an observed name) and retained on stack teardown. No actual provider adoption or deletion occurred. The exact fetch marker is `X-Requested-With: XMLHttpRequest`, as documented by Cloudflare's [AJAX session-management guidance](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/#ajax); real expired-cookie behavior still needs the deployed check.
- Reused the existing Wrangler OAuth credential through the `cf` CLI for read-only account inspection, without printing its token. The authenticated account reported no configured Access identity providers. Reading Organization settings returned 403, so deployment still needs appropriately scoped Cloudflare/Alchemy authentication. No Cloudflare resources were changed.
- Read-only CLI inspection confirmed account `a07a8aaa70c92c93aba98ced034eeb35` owns the active `alessandrojcm.dev` zone, ID `5798619c3b2a6e10f1d0271ff6edbd5b`. The `cf` CLI was used for resource reads alongside the existing Wrangler project; no migration or deploy command was run. GitHub OAuth credentials are still needed because no GitHub Access provider is configured in that account.
- Existing fnox Sprite secret references resolve. Generated a project-specific 256-bit Brain password in the local fnox keychain, exposed as `BRAIN_PASSWORD` through a metadata-only config reference. No password was printed or committed and no running Brain password was changed. Token suitability for the selected Brain and the private Brain URL still need confirmation before deployment.
- Opus re-review confirmed the original functional findings closed. It identified shared in-flight cache work and refresh bursts in the first correction; the value-only/request-local design and concurrency/cancellation regressions closed both. Additional stylistic suggestions (operation dispatch, common response-header constant and handle-helper similarity) were left as optional adjacent cleanup. Real request-context behavior, hard isolate termination and all deployed acceptance remain unverified.
- Final verification after the concurrency correction: `mise exec -- pnpm run verify` passed with 33 test files / 270 passing tests and the same three existing platform skips; builds, typechecks, Effect rules, formatting and lint were green. `fnox --no-daemon --non-interactive check --all` resolved all five declared secrets without printing values. A second scoped lint-fix/format pass was unchanged. No live-Sprite or Access sign-in proof is inferred from these local results.
