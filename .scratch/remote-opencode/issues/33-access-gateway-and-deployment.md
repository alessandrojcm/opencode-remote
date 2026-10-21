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

1. Supply an authenticated Cloudflare deployment profile/token/account, existing zone ID, current Access team domain/display name, exact allowed email, and GitHub OAuth client credentials (callback at the Access team).
2. Supply the private Brain URL and server-side locations of its restricted Sprite token and OpenCode password. It must run the updated emitted Brain and gateway plugin with `/srv/brain` as its Control plane Location, plus a provisioned Project/Sandbox.
3. Inspect the real Alchemy plan before applying shared Organization/PIN settings. Prove the real-zone resources, owner-only GitHub and PIN sign-in, fetch expiry behavior, private-data-free shell caches and disabled bypass URLs.
4. Prove live SSE, Project shell/Pty and reconnect/authoritative refetch after a real Brain restart through the deployed gateway. Neither local echo WebSockets nor fake SSH count as that acceptance evidence.
