# Spike: does Sprites 2 remove our Sprite workarounds?

Type: prototype
Status: resolved
Blocked by: None
Map: [../map.md](../map.md)
Prototype: throwaway scripts (deleted after the spike; results in the research file); disposable Sprites named `s2spike-*` in the User's Sprites 2 beta organization only

## Question

Sprites 2 (public beta, 2026-12-01 API) adds native SSH into each Sprite, a Sprite-to-Sprite internal network, API-minted scoped tokens, custom images and checkpoint forks. **Can the Brain reach and manage Sandboxes on Sprites 2 without `sprite proxy`, the per-Sandbox sshd fixture, and the broad dashboard token, while keeping Task holds and the relay's wake path?** The answer decides whether to move the Brain and Sandboxes to Sprites 2 and how [54](54-swappable-sandbox-provider.md) should shape the transport seam.

## Context (desk research, 2026-12-08)

Sources: [Sprites 2 overview](https://docs.fly.io/sprites/sprites-2/overview.md), [feature guides](https://sprites2-docs.fly.dev/), `ssh docs@sprites.dev` (full reference, no account), OpenAPI at `https://api.sprites.dev/openapi.json?version=beta-2026-12-01`.

Workarounds Sprites 2 might remove:

- **Brain-to-Sandbox transport.** Today: sshd on `127.0.0.1:2222` per Sandbox, `sprite proxy -W` ProxyCommand, `PerSourcePenalties no`, ambiguous 255 on remote kills, ControlMaster dying with the proxy ([brain/README.md](../../../brain/README.md)). Sprites 2 offers two options:
  - **Native SSH:** `NAME--default--ORG@sprites.dev`. A headless client can authenticate with an **SSH certificate carrying a key-bound token**. The token is minted with `ssh_key` on `POST /v1/tokens`, the key self-signs with `-O extension:token@sprites.dev=fm2_...`, and the key needs no browser approval. Token scope applies: shell needs `console`, commands/git/`-L` need `exec`, sftp/scp need `fs`. Only `-L` to exactly `127.0.0.1` is allowed.
  - **Internal network:** a TCP or HTTP service on the Sandbox, reached by the Brain at `SERVICE--SPRITE.sprite.internal:PORT` through a per-service grant. An incoming connection wakes the target.
- **Tokens.** Today: dashboard-only restricted tokens, no exec-without-destroy, broad token reused ([sprites-tokens-and-connectors](../research/sprites-tokens-and-connectors.md)). Sprites 2: `POST /v1/tokens` mints children with `ttl`, `name_prefix`, `max_sprites`, per-Sprite action lists and `mint_ttl`. One child can be revoked with `POST /v1/tokens/revoke`. **Caveat:** `POST /keep-awake` "needs a full-access token".
- **Sandbox setup.** Sprites 2 can create a Sprite from a tagged `linux/amd64` image (`config.image_url`) or fork a checkpoint. That could ship sshd, rsync, the fs agent and the guarded `.bashrc`.
- **Brain sleep.** `auto_idle: false`, or `idle_timeout_ms` up to 24 h.

Risks and unknowns:

- **Task holds.** The Sprites 2 docs mention only keep-awake **leases**: one per Sprite, at most an hour, each replacing the last. `/.sprite/api.sock` still exists (`http://sprite.internal/` serves it), but no Sprites 2 page mentions the Tasks API. The User expects it is still there. `TaskHolds`/`brain.task` depend on several named holds.
- **API differences.** No `/proxy` and no `fs/read` or `fs/list`. Mutations stream NDJSON with HTTP 200 even on failure (check the last line for `"type":"error"`). The non-TTY exec WebSocket framing matches Sprites 1 (bytes 0–4), so `worker/src/sprites-exec.ts` may work unchanged.
- **SDK.** `@fly/sprites` has no beta. `latest` is 0.2.5, and `dev`/`rc` are older 0.0.1 tags. Hey API `@hey-api/openapi-ts@0.99.0` generates a client from the beta spec: 83 operations, passes `tsc --strict` with TypeScript 6.0.3. It crashes on TypeScript 7 (`ts.SyntaxKind` undefined), so pin TypeScript 6. The spec omits `Sprites-Api-Beta` and the cluster paths the guide documents (`/v1/clusters/{cluster}/service-grants`, `/v1/clusters/{cluster}/fork`).
- **Beta terms.** `iad` only, a separate new organization (connectors don't carry over), no migration tool, no SOC 2 or EU DPA.
- **Unchanged.** Phone traffic still needs the Sprite URL to wake the Brain. The internal network only links Sprites, so [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md) stands.

## Probes

Each probe records commands, outputs and timings in `research/sprites-2-spike.md`. Destroy every `s2spike-*` Sprite and revoke minted tokens at the end.

1. **Client.** Generate a Hey API client from the pinned beta spec, with the beta header injected by the client config. Drive create/get/exec/delete with it. Confirm whether the `@fly/sprites` 0.2.5 exec WebSocket and the Worker's `SpriteExec` framing work against a Sprites 2 Sprite with the beta header.
2. **Tasks API vs leases.** Inside a Sprite, list `/.sprite/api.sock` (and `http://sprite.internal/`) endpoints. Create two named Tasks, release one and check the Sprite stays awake, then release the other and check it sleeps. Use in-VM sampling, not control-plane status (as in ticket 32). If Tasks are gone, check whether a minted child token or `sprite-env keep-awake` can hold, and how leases would map onto `TaskHolds`.
3. **Native SSH transport.** Mint a key-bound child token (`exec`, `fs`, `console` on one Sprite) and certify a fresh key with it. Measure from the Brain-shaped host (a Sprites 2 Sprite):
   - ControlMaster multiplexing;
   - long-running commands and the exit/signal status of a remotely killed process (the 255 case);
   - rsync `pull`;
   - a burst of ~20 concurrent connections (no penalty refusals);
   - token expiry and revocation on an open master.
4. **Internal-network transport.** Register sshd (and, separately, the fs agent over TCP if practical) as a service on a Sandbox Sprite and grant the Brain Sprite access. Measure the same items as probe 3, plus:
   - waking from warm and from cold;
   - whether an open connection keeps the target awake;
   - whether closing it lets the target sleep.
5. **Scoped tokens.** Mint the Brain's intended token: `name_prefix: "s2spike-sbx-"`, `max_sprites`, actions without `destroy` on existing Sprites. Confirm with 403s that it can't touch the Brain Sprite or other prefixes. Record which lifecycle operations (keep-awake, label, service grants, URL settings) still need the root token.
6. **Sandbox image.** Create a Sandbox from a small custom image with sshd, rsync and Node, or from a forked checkpoint. Record pull/fork-to-ready time and whether the `bind` warnings disappear.
7. **Relay wake path.** From a plain HTTP client holding an org token, check that the private Sprite URL of a warm/cold Sprites 2 Brain wakes it and that a long-lived SSE response keeps it awake. Repoint the Worker only if this passes and the User approves.

## Acceptance

- [x] `research/sprites-2-spike.md` answers each probe with evidence, or marks it **UNVERIFIED** with the reason.
- [x] A recommendation: move or don't. If moving, name the transport (native SSH or internal network), the hold mechanism and the client (generated or SDK), and list the follow-up tickets (transport Layer per [54](54-swappable-sandbox-provider.md), token provisioning, Blueprint images, dogfood migration).
- [x] No resources left behind: the `s2spike-*` Sprites are destroyed and the minted tokens revoked or expired.

## Needs from the User

- Join the beta (**Try the beta** on the Sprites dashboard page; only org admins see it) and share the new organization's slug.
- A Sprites 2 root token from `fly.io/dashboard/<org>/sprites`, stored in fnox under a new name (proposed `SPRITES2_TOKEN`), separate from the Sprites 1 `SPRITE_TOKEN`.
- Approval to create and destroy disposable `s2spike-*` Sprites in that organization (beta billing goes through the existing org).

## Answer

**Move to Sprites 2.** The evidence and limits are in [research/sprites-2-spike.md](../research/sprites-2-spike.md). The User confirmed the move on 2026-12-08.

The Tasks API is gone in Sprites 2 without notice: Fly's beta overview and reference don't list it as removed, and give no roadmap. The replacement is one keep-awake lease per Sprite, plus idle settings and holds from running sessions or open connections. The rework is split into:

- [62](62-sprites-2-holds-on-keep-awake-lease.md): Brain holds on the keep-awake lease.
- [63](63-internal-network-sandbox-transport.md): Sandbox transport over the internal network.
- [64](64-sprites-2-scoped-tokens.md): scoped child tokens.
- [65](65-sprites-2-api-client.md): Sprites 2 API client.
- [66](66-sandbox-templates-by-fork.md): Sandbox templates by fork.
- [67](67-dogfood-on-sprites-2.md): dogfood migration.

## Comments

- 2026-12-08: probes run; evidence in [research/sprites-2-spike.md](../research/sprites-2-spike.md).
  - **Recommendation:** move.
  - **Transport:** our own sshd as an internal-network TCP service with label grants. Native SSH has better exit semantics, but it caps at 16 concurrent sessions per Sprite, and an idle master doesn't hold the Sandbox.
  - **Holds:** the Tasks API is gone; merge holds into the single `/v1/self/keep-awake` lease.
  - **Clients:** `@fly/sprites` 0.2.5 plus a Hey API client for the new endpoints.
  - **Tokens:** a prefix-scoped Brain child token without `destroy`, and a proxy-only relay token.
  - **Cleanup:** every `s2spike-*` Sprite was destroyed, the org grant deleted and the child tokens revoked.
