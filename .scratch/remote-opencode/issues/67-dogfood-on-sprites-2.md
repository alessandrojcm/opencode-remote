# Move the dogfood Brain and Sandbox to Sprites 2

Type: task
Status: open
Blocked by: 62, 63, 64, 65, 66
Spec: [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)

## Outcome

`brain-dogfood` and its Sandbox run in the Sprites 2 org (`alessandro-cuppari-sprites-2`, `iad`). The relay Worker reaches the Brain with the proxy-only token. The Sprites 1 dogfood is destroyed.

## Context

Sprites 2 has no migration tool: we create new Sprites and copy what we need. The dogfood tooling is in `tooling/dogfood/` ([README](../../../tooling/dogfood/README.md)), and provider auth moves with the explicit `auth export`/`auth import --server` transfer. Ticket 61 verified that the private Sprite URL still wakes the Brain (2–4 s) and that an open SSE stream holds it ([evidence](../research/sprites-2-spike.md#7-relay-wake-path)).

## Scope

- Point `dogfood:apply`/`dogfood:deploy` at the Sprites 2 org, using the transport, hold, token and template work from 62–66.
- Repoint the relay Worker (URL and token), then pair the app again.
- Transfer provider auth explicitly. Sessions and the Brain database don't carry over unless the User asks.
- Update `AGENTS.md`, `sprites/README.md`, `brain/README.md`, `infra/README.md` and `tooling/dogfood/README.md`. They describe the Tasks API, `sprite proxy`, the sshd fixture and the shared token.
- After the User confirms the new Brain works from the phone, destroy `brain-dogfood`/`sbx-dogfood` on Sprites 1 and retire `SPRITE_TOKEN`.
- Measure phone → `iad` latency through the relay. Ticket 61 didn't cover it.

## Acceptance

- [ ] The OpenCode app pairs and runs a Project turn on the Sprites 2 Brain. The Brain sleeps when idle and wakes from the phone.
- [ ] No Sprites 1 dogfood resources remain once the User confirms the move.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [56](56-production-relay-and-pairing.md), [tooling/dogfood/README.md](../../../tooling/dogfood/README.md).
