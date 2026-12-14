---
status: proposed
supersedes: 0006
---

# The tailnet relay runs the official Tailscale client on a Fly Machine

ADR 0006 put the Brain behind the User's tailnet, with the relay inside a Cloudflare Durable
Object. The tailnet part stands; the host changes. The relay is now one always-on Fly Machine
running the official Tailscale client:

```text
OpenCode app ─ Tailscale ─ tailscale serve (https://opencode.<tailnet>.ts.net, Fly Machine)
  ─ relay on 127.0.0.1 ─ HTTPS ─ private Sprite URL ─ Brain
```

## Decision

- **Official Tailscale on a Fly Machine.** One `shared-cpu-1x` 256 MB Machine in `lhr`, in the
  Sprites organization, with a 1 GB volume for Tailscale's state (node key and certificate). It has
  no public services or addresses; it is reachable only over the tailnet. Tailscale 1.106.5's
  binaries and Node 26.12.0 are pinned in `relay/Dockerfile`.
- **Serve terminates HTTPS and names the caller.** `tailscale serve` serves the MagicDNS name
  with Tailscale's Let's Encrypt certificate and forwards to the relay on localhost with the
  caller's login in `Tailscale-User-Login`. Serve strips that header from what clients send and
  sets it only for user devices; tagged devices get none
  ([Tailscale Serve](https://tailscale.com/kb/1312/serve#identity-headers)). The relay listens on
  `127.0.0.1` only, so nothing but Serve can supply it.
- **The policy is unchanged.** `relay/src/relay-policy.ts` is ADR 0006's `decide`: only
  `TAILNET_OWNER`'s devices, then the OpenCode credential exactly as before, then a forward to the
  private Sprite URL with the proxy-only token. `Tailscale-*` headers never reach the Brain.
  Requests still go through the Sprite URL, so they wake a paused Brain.
- **The node is tagged and joins with an OAuth client.** It advertises `tag:opencode-relay`. The
  tailnet policy defines the tag and lets only members' devices start connections. The Machine
  joins with a Tailscale OAuth client secret, which the official client accepts as an auth key for
  tagged nodes and which does not expire; it is used only when the volume has no state.
- **Deployed by the stack.** Alchemy's Fly provider owns the App, its secrets and the Machine. The
  Deploy workflow builds `relay/` and pushes it to GHCR, then deploys it pinned by digest.

## Why not the Durable Object

The Durable Object relay of ADR 0006 needed a vendored, one-author WebAssembly port of
Tailscale, whose glue kept yielding bugs; a cron trigger and an alarm to keep the node existing
(the first production cron trigger took ten minutes to fire); DERP for every packet, because
Workers have no UDP; and it hid Tailscale's errors (production sat in `NeedsLogin` with no
reason logged, the auth key having expired). The Fly Machine runs Tailscale as Tailscale ships it.

Tailscale on the Brain Sprite stays rejected (ADR 0005): tailnet traffic neither wakes nor holds a
paused Sprite. The Machine only forwards to the Sprite URL.

## Consequences

- Cost: `shared-cpu-1x` 256 MB always on is $2.19 per 30 days in the cheapest regions (`lhr` may
  differ), plus about $0.15 a month for the volume. Fly's Free plan gives the personal organization
  $5 a month, shared with any Sprites there; other organizations pay as they go.
- CI needs `FLY_API_TOKEN` (a Fly org token for the Sprites organization) and
  `TAILSCALE_OAUTH_CLIENT_SECRET`; `TAILSCALE_AUTHKEY` is no longer read. The GHCR package
  `remote-opencode-relay` must be public, because the Machine pulls it anonymously.
- `tailnet/` and the relay Worker are gone. `worker/` remains only as the workerd test bed for the
  Sprites client's workerd transport; nothing deploys it.
- One Machine is a single point of failure; Fly restarts it, and a host failure means waiting
  for Fly or recreating the Machine.
