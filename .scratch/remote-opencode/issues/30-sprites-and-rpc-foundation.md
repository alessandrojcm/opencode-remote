# Implement restricted Sprites integration and shared RPC foundations

Type: task
Status: open
Blocked by: 26
Slice: A
Spec: [§2, §8](../spec.md#2-architecture-and-ownership)

## Outcome

Shared Effect services and contracts that Brain and Worker can use without leaking management credentials into the browser or Sandbox.

## Scope

- Wrap documented `@fly/sprites` operations behind an Effect service with injected restricted credentials, typed errors and test doubles.
- Verify SDK operation on Bun/workerd; supply the package-metadata bundler alias and Worker fetch-upgrade exec path.
- Establish shared `Rpc.Definition`/Effect Schema conventions and authenticated calls to `/srv/brain` with explicit Project arguments.
- Define token status/creation accounting support: caps count lifetime creations, replacement is manual. Feature-specific RPC schemas belong to their feature tickets.

## Acceptance

- [ ] Contract/service tests cover valid calls, malformed data, upstream errors and credential redaction.
- [ ] Bundled code runs in workerd without package-file reads or unsupported WebSocket header assumptions.
- [ ] Brain/Sandbox prefix separation is tested; no org token is introduced.
- [ ] A restricted live test validates required transport operations; report credential blockers and clean up its resources.

## References

[Token findings](14-probe-sprites-tokens-and-connectors.md), [stack integration details](25-control-plane-stack.md). Do not reopen parked large-clone probing in ticket 17.
