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
