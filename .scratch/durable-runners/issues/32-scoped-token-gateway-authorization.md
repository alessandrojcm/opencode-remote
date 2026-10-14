# Scoped Namespace token gateway authorization

Type: task (HITL)
Status: claimed
Blocked by: none
Map: [../map.md](../map.md)

## Question

Why does the scoped `NSC_TOKEN`, injected through `fnox`, successfully create, activate, and delete a Devbox but receive `403 access denied` when opening the Namespace agent gateway despite the token UI showing `instance/dial_host`? Confirm the effective Keychain token and its identity/resource scope, then obtain Namespace's authorization reason if needed. Do not record the token value in the repository.

## Comments

- Diagnostic request id: `ov6gofd24vj6f9t4supkagbu7c` (2026-10-08). Namespace returned `403 access denied` for `wss://gate.<ingress-domain>/<instance-id>/hsvc.unixsocket?name=agent`. The Devbox and backing instance were deleted after the probe.
- Deferred at the User's direction while [Workerd-compatible Namespace agent transport](31-workerd-compatible-namespace-agent-transport.md) establishes the viable transport.
- [Workerd-compatible Namespace agent transport](31-workerd-compatible-namespace-agent-transport.md) is resolved. The gateway credential now blocks step 2 of [SSH and SFTP over the Namespace gateway in workerd](35-ssh-over-gateway-in-workerd.md), which uses the `name=ssh` gateway. Check whether the 403 also applies to SSH.
- From [SSH and SFTP over the Namespace gateway in workerd](35-ssh-over-gateway-in-workerd.md): the `ssh` gateway works with `devbox login` browser credentials. The slice's credential is a User-pasted scoped token, so this ticket now decides whether the chosen SSH transport works with that credential: test the scoped token on `name=ssh` as well as `name=agent`.
- 2026-10-08 investigation (scripts `scripts/scoped-token-{gateway,bisect,cli}.ts` on `spike/ssh-over-gateway`, commit `84f8c0f`). Every Devbox created was labelled `opencode-spike=scoped-token-gateway` and deleted. Every bisect token was revoked. No token value was printed.
  - **The token in Keychain**: an opaque `nsrt_` revokable token (not a JWT). Its metadata is `devbox-manager-token-for-real`, `TENANT_SCOPE`, active, expires 2026-10-09T10:32Z, grants `devbox:* [*]` and `instance:* [exec, dial_host]`. This matches the UI.
  - **The scoped token works for** creating a Devbox, `Activate` with `includeSshCredentials` (it returns the SSH key) and deleting it.
  - **The scoped token is refused on both gateways**: `name=agent` returns 403 `access denied (rid=hn5r2g3p06ccarr0d6bp11q59g)`, and `name=ssh` returns 403 `access denied (rid=eh01tgdbl78a8ia8c4vi4tsgfs)`. The body has no `missingAccessPermissions` detail. For the same instance, the `devbox login` token opens both, and SSH `echo` exits 0.
  - **Namespace's own CLIs also fail** when given the scoped token through `NSC_TOKEN_FILE`. `devbox exec` gets `websocket: bad handshake` on `name=agent`. `nsc ssh -T` gets `access denied (rid=75jm96l70943hd0kejmuu376b0)`.
  - **Grant bisect** (fresh 1-hour revokable tokens, each probed on both gateways):
    - current grants: 403
    - plus `instance:ssh`: 403
    - plus `ingress:access`: 403
    - current grants under `TENANT_MEMBERSHIP_SCOPE`: 403
    - `instance:*` cannot be granted: `requested permissions are not allowed in revokable tokens: [instance:*]`
    - a token with no access restriction cannot be created: `at least one policy is required`
  - **Conclusion**: none of the public permissions we could grant gets a revokable token through the Devbox gateway. This is an authorisation gap on Namespace's side, not a missing grant on our side. Only Namespace can give the reason, and whether some grant or token type would work.
- 2026-10-09: the docs' permissions page lists nothing for SSH beyond `instance:ssh` and `instance:dial_host`, and both are already tested. One clue is that the role matrix treats "SSH/VNC" as a member-role capability. We then tested whether ownership matters (`scripts/scoped-token-membership-owner.ts`, spike commit `ff8d083`). A 1-hour `TENANT_MEMBERSHIP_SCOPE` token with grants `devbox:*` and `instance:{exec,dial_host,ssh}` created its own Devbox and activated it with SSH credentials. It was still refused on both gateways: `name=agent` returned 403 `rid=vevqbfq9413k6gf4tn4pmfh2u4`, and `name=ssh` returned 403 `rid=nqkb2nkntk8h8efmot6t24a290`. The Devbox was deleted and the token revoked. Being the owner does not explain the 403. Every revokable token we can create is refused by the Devbox gateway, so the next step is asking Namespace.
- From [Brain-to-Devbox transport after the workerd finding](36-brain-to-devbox-transport-revisited.md): the slice's transport is SSH only, over `name=ssh` ([ADR 0001](../../../docs/adr/0001-ssh-only-devbox-transport.md)), so `name=agent` no longer matters. Put two more questions to Namespace in the same conversation: (1) is SSH over the `name=ssh` gateway supported for a client that isn't the SDK (our own WebSocket-to-`ssh2` connection, using the SDK's URL shape and gateway token)? (2) Is there a source for the Devbox SSH host key, given that `Activate` returns none? If Namespace says revokable tokens can never use the gateway, [Credential storage and injection](13-credential-storage-and-injection.md) reopens; the transport stays.
