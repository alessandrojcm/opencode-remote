# Move the dogfood Brain and Sandbox to Sprites 2

Type: task
Status: resolved
Blocked by: 64 (only its deployed-Worker check, which the phone check covers)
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

- [x] The OpenCode app pairs and runs a Project turn on the Sprites 2 Brain. The Brain sleeps when idle and wakes from the phone.
- [x] No Sprites 1 dogfood resources remain once the User confirms the move.
- [x] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [56](56-production-relay-and-pairing.md), [tooling/dogfood/README.md](../../../tooling/dogfood/README.md).

## Comments

### 2026-12-09: rollback to the Sprites 1 Brain (written before the Worker cutover)

The Sprites 1 pair (`brain-dogfood`/`sbx-dogfood` in `alessandro-cuppari`, URL `https://brain-dogfood-xmsi.sprites.app`) stays running and unchanged as the rollback target.

The production Worker before the cutover, from Alchemy state `RemoteOpenCode/production/Gateway`:

- Worker `remoteopencode-gateway-production-724is65c4ndkuwun`, version `46e7a19e-97df-4dbf-9387-781485a814fb` (deployment `d7f52a34-889d-47ae-9065-442368f2ab3b`).
- The ticket 56 relay build, from before ticket 64, which sends `BRAIN_SPRITE_TOKEN` (the broad Sprites 1 token) as the bearer.
- `BRAIN_ORIGIN=https://brain-dogfood-xmsi.sprites.app`, `BRAIN_SPRITE_NAME` empty, and `BRAIN_PASSWORD` = the Sprites 1 Brain's own password.

**Fast rollback** (seconds; restores that version's code, vars and secrets):

```sh
cd worker && mise exec -- pnpm exec wrangler rollback 46e7a19e-97df-4dbf-9387-781485a814fb \
  --name remoteopencode-gateway-production-724is65c4ndkuwun -m "Roll back to the Sprites 1 Brain"
```

This leaves Alchemy state describing the Sprites 2 deploy. Before the next `infra:deploy`, either finish the rollback through Alchemy (below) or redeploy the Sprites 2 inputs.

**Rollback through Alchemy** (the documented path; the current relay build against the Sprites 1 Brain). Pass the non-secret inputs from state (zone `5798619c3b2a6e10f1d0271ff6edbd5b`, team domain `alessandrojcm.cloudflareaccess.com`, organization name `spring-surf-cc23.cloudflareaccess.com`, the GitHub IdP and posture rule IDs in the `GitHubOwner`/`OwnerThroughCloudflareOne` policies, the owner email). Then:

- `BRAIN_ORIGIN=https://brain-dogfood-xmsi.sprites.app`
- `BRAIN_PASSWORD` read from `~/.config/remote-opencode-dogfood/brain-password` on the Sprites 1 Brain (`sprite exec -o alessandro-cuppari -s brain-dogfood`)
- `BRAIN_RELAY_TOKEN` = the Sprites 1 `SPRITE_TOKEN` (Sprites 1 has no child tokens; infra README "Sprites 1")
- no `BRAIN_SPRITE_NAME`

Then run `mise exec -- pnpm run infra:deploy`, with each secret injected from the environment and never put on argv.

### 2026-12-09: Sprites 2 pair created and the relay cut over; the phone check and Sprites 1 teardown remain

**Tooling** (branch `67-dogfood-on-sprites-2`):
- `DOGFOOD_TRANSPORT=sprites-internal` (with `DOGFOOD_ORG=alessandro-cuppari-sprites-2`) points `dogfood:apply`/`deploy`/`verify` and `pnpm run pair` at Sprites 2. See [tooling/dogfood/README.md](../../../tooling/dogfood/README.md#sprites-2-the-current-dogfood).
- Findings that shaped it:
  - `sprite proxy` fails on Sprites 2 (`websocket: bad handshake`), so there is no operator SSH.
  - The Sprite URL routes only to the default `http` service, which can't be deleted (`services create http` replaces it), so the Brain is `http` on port 4096.
  - `sprite file push` writes files as root.
  - The Sprites 2 `sprite-env services list` returns an object keyed by name.

**Created** (org `alessandro-cuppari-sprites-2`):
- `brain-dogfood`: `https://brain-dogfood-b7mrd.sprites.app`, label `remote-opencode-brain`, the Brain as service `http` on 4096.
- `sbx-dogfood`: label `remote-opencode-sandbox`, `sshd` TCP 2222 with `exposure: internal`, the Working copy at `/projects/remote-opencode` from the committed HEAD.
- `sbx-template` (empty, labelled) and org grant `remote-opencode-sshd`, both from `sprites-tokens.ts setup`.
- The Brain child (`sbx-`, `max_sprites` 1000, 90 days), from `rotate brain`.
- The relay child (`proxy` on `brain-dogfood`), from `rotate relay --keychain`. `--worker` wasn't used: there was no Cloudflare API token, only wrangler OAuth, so `infra:deploy` set the Worker secret from the keychain.
- `dogfood:apply` checks passed: authenticated Brain API, routed Project read, Sandbox SSH over the internal network, routed shell cwd, and no Sprites token in the Sandbox shell. The Brain started with an empty database.

**Provider auth: nothing to transfer.** The Sprites 1 Brain, read only (`opencode auth list`/`export --server`, plus a read-only row count of its database), has 0 `credential`/`account` rows. Its logins were lost when it was recreated on 12-07 (ticket 60) and never re-added. So the new Brain has no provider login. The User must log in there, or separately authorize another explicit `auth export`/`auth import --server` from a machine that has the logins. MCP auth stays excluded: `fly-mcp` logs `needs_auth`.

**Relay cutover** (User-approved):
- `infra:plan` showed only `Gateway` changing: `BRAIN_ORIGIN` and `BRAIN_PASSWORD` updated, `BRAIN_RELAY_TOKEN` created, `BRAIN_SPRITE_TOKEN` unbound. Access, the Organization and the policies were noop.
- `infra:deploy --yes` made Worker version `cf7bd092-4846-4e99-9676-e64ed27a5e25` (deployment `2888dc20-694c-40b7-bd8b-db175b68aac4`, 12:01Z).
- The inputs came from Alchemy state, because no root `.env` exists (infra README).

**Verification:**
- The relay token opens `<Brain URL>/healthz` (200); without a token the URL answers 302.
- **Through the deployed Worker: UNVERIFIED from the operator's Mac.** Access needs the Cloudflare One client. `warp-cli connect` failed (port 53 held by mDNSResponder) and blocked the Mac's egress until the User disconnected it; leave WARP alone. Without it Access answers 403, as designed.
- The relay code with the deployed bindings, run locally (`worker dev` with a test Access JWT, `BRAIN_ORIGIN` = the new Brain, the keychain relay token and the Brain password) against the real Sprites 2 Brain:
  - Worker `/api/healthz` 200;
  - a relayed `/api/info` 200 (0.11 s);
  - a wrong password got 401, and no Access JWT got 401, both from the Worker.
- **Brain wake through the relay:** after `sprite-env stop` the API showed the Brain `cold`. The first relayed `/api/info` returned 200 in 12.3 s (cold boot, Service start and server ready), the next in 0.15 s.
- **Sandbox cold wake over the internal network** (closes ticket 63's last item): `sprite-env stop --cold` on `sbx-dogfood` was accepted. The Sandbox's `/proc/uptime` then read 81 s (from about 4 h). The Brain's reconnecting ssh client was 82 s old and the sshd session it opened 78 s old, so the Brain's connection woke the cold Sandbox in about 4 s, boot included. API sampling every 2–3 s never saw `cold`, because the wake was immediate. `dogfood:verify` passed afterwards.
- **The Brain doesn't sleep when idle (FAILS).** With no client and no keep-awake lease (`keep_awake_until_ms: null`, `auto_idle` on with 30 s), API sampling every 15 s showed both Sprites `running` for 4 minutes. The Brain's only open session was its fs agent ssh session to the Sandbox, open since boot. After `ssh -O exit` the Brain reopened it within a second, and both still stayed `running` for 3.5 minutes. Likely cause: that permanent internal-network session holds both ends; not proven. Ticket 63 recorded that the fs agent connection holds the Sandbox for the Brain's lifetime (ticket 41). Billing impact: the pair is effectively always on.
- **CI rotation:** environment `sprites-admin` created, with branch policy `main`, secret `SPRITES2_ROOT_TOKEN` and variables `SPRITES_BRAIN`/`SPRITES_BRAIN_TOKEN_FILE`. The dispatched run [48342979188](https://github.com/alessandrojcm/opencode-durable-objects/actions/runs/48342979188) succeeded (`gate`, `rotate`): new Brain token id `…:ce7415…`, the previous one revoked. `sprites-tokens.ts status` and `dogfood:verify` passed afterwards.

**Remaining:**
1. Provider login on the new Brain (see above).
2. The User pairs the phone (`pnpm run pair` with the Sprites 2 variables; the code lives 5 minutes) and checks a Project turn and wake from the phone. This also covers the deployed Worker path and the phone → `iad` latency measurement.
3. Brain idle sleep: done in [69](69-idle-sleep.md) (both Sprites sleep ~2 min after last use; verified 2026-12-10).
4. After the User confirms: destroy the Sprites 1 pair and retire `SPRITE_TOKEN` (not approved yet).

### 2026-12-10: teardown and Sprites 1 cleanup done; resolved

- **Phone check passed.** After logging in to a provider on the new Brain, the User ran turns from the phone through the relay. Idle sleep was already verified in [69](69-idle-sleep.md).
- **Teardown.** `brain-dogfood`/`sbx-dogfood` in the Sprites 1 org `alessandro-cuppari` were destroyed; that org is empty. The Worker rollback to version `46e7a19e…` above no longer has a Brain to reach.
- **Cleanup** (branch `sprites-1-cleanup`): `fnox.toml` no longer has `SPRITE_TOKEN`, `SPRITES_TOKEN`, `SPRITE_SPIKE_TOKEN`, `TIGRIS_PROBE_AWS_ACCESS_KEY_ID` or the `BRAIN_SPRITE_TOKEN`/`SANDBOX_SPRITE_TOKEN` aliases. The Brain lost the `sprite-proxy` transport, the Tasks API holds Layer, the Sprites 1 provisioner and its `.bashrc` guard, the Config-repo Brain token mode and the `BRAIN_SANDBOX_TRANSPORT`/`BRAIN_SPRITE_HOLDS`/`BRAIN_SPRITES_ORG`/`BRAIN_SPRITE_CLI` switches. The dogfood tooling targets the Sprites 2 org by default, with state only in `.dogfood/sprites-2/`. The User revokes the retired Sprites 1 token in the Fly dashboard.
- Not measured: phone → `iad` latency through the relay.

## Answer

The dogfood Brain and Sandbox run in the Sprites 2 org `alessandro-cuppari-sprites-2`, behind the relay's proxy-only child token. The phone pairs and runs turns, both Sprites sleep about two minutes after last use, and the Sprites 1 pair is destroyed. Sprites 2 is the only path in the code.
