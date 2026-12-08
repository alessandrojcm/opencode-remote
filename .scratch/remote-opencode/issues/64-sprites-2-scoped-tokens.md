# Replace broad Sprite tokens with Sprites 2 child tokens

Type: task
Status: open
Blocked by: None
Spec: [§2](../spec.md#2-architecture-and-ownership)

## Outcome

- The Brain holds a token that can create and manage only Sandbox-prefixed Sprites, up to a cap, with no `destroy`.
- The relay Worker holds a token that can only reach the Brain's URL.
- The root token stays off both.

## Context

Today the Brain, the Sandbox lifecycle and the Worker all use the same broad dashboard token: the `fnox.toml` aliases `BRAIN_SPRITE_TOKEN` and `SANDBOX_SPRITE_TOKEN` both point at `SPRITE_TOKEN` ([infra/README.md](../../../infra/README.md#provisioning-inputs)). Sprites 2 mints child tokens through the API (`POST /v1/tokens` with `ttl`). Ticket 61 verified ([evidence](../research/sprites-2-spike.md#5-scoped-tokens)):

- A Brain-shaped child token (`name_prefix`, `max_sprites`, actions without `destroy`):
  - `GET /sprites` is filtered;
  - creating outside the prefix or exec on another Sprite → 403;
  - destroy → 403;
  - keep-awake works with `start`/`stop`.
- A relay-shaped child token (`{"<brain>": ["proxy"]}`): opens the Brain's private URL, 401 on other Sprites' URLs, 403 on exec.
- `GET /v1/tokens/self` returns `sprites_created`, an authoritative per-token creation count.
- `POST /v1/tokens/revoke` revokes one child (204, then 401).
- Children expire after at most a year, or when their parent does.

## Scope

- **Decide where the root token lives** (the User's machine through fnox, or a Worker secret) and who mints and rotates children. Ask the User.
- **Brain token:**
  - Prefix `sbx-`, a `max_sprites` cap, actions `read,create,exec,fs,start,stop,services,update,checkpoint,fork`, no `destroy`.
  - Destroy and Reset go through whatever holds `destroy` (ticket 38 decides).
  - Label assignment needs org-admin rights, so set labels at creation ([63](63-internal-network-sandbox-transport.md)).
- **Relay token:** `proxy` on the Brain Sprite only. Update `worker/src/index.ts`, `infra/stack.ts` and `alchemy.run.ts`.
- **Token accounting:** replace the deferral in [sprites/README.md](../../../sprites/README.md#token-accounting) with `sprites_created` against the token's `max_sprites`.
- Update [infra/README.md](../../../infra/README.md) (credential boundaries) and the fnox aliases.

## Acceptance

- [ ] A live check shows each token's denials: wrong prefix, destroy and another Sprite for the Brain token; exec and another URL for the relay token.
- [ ] The Worker relays to the Brain with the proxy-only token.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [research/sprites-tokens-and-connectors.md](../research/sprites-tokens-and-connectors.md), [56](56-production-relay-and-pairing.md).
