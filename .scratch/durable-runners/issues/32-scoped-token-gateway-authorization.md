# Scoped Namespace token gateway authorization

Type: task (HITL)
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

Why does the scoped `NSC_TOKEN`, injected through `fnox`, successfully create, activate, and delete a Devbox but receive `403 access denied` when opening the Namespace agent gateway despite the token UI showing `instance/dial_host`? Confirm the effective Keychain token and its identity/resource scope, then obtain Namespace's authorization reason if needed. Do not record the token value in the repository.

## Comments

- Diagnostic request id: `ov6gofd24vj6f9t4supkagbu7c` (2026-10-08). Namespace returned `403 access denied` for `wss://gate.<ingress-domain>/<instance-id>/hsvc.unixsocket?name=agent`. The Devbox and backing instance were deleted after the probe.
- Deferred at the User's direction while [Workerd-compatible Namespace agent transport](31-workerd-compatible-namespace-agent-transport.md) establishes the viable transport.
