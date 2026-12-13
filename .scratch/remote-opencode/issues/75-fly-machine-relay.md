# Relay the Brain over the User's tailnet from a Fly Machine

Type: prototype
Status: claimed
Blocked by: None
Branch: `spike/fly-machine-relay`

## Question

Can a small always-on Fly Machine running the official Tailscale client replace the Durable
Object relay (ticket 74, [ADR 0006](../../../docs/adr/0006-stock-opencode-clients-through-the-users-tailnet.md))
as the way into the Brain, with the same guarantees: only the User's untagged devices, the
OpenCode credential checked before anything reaches the Brain, and a paused Brain woken through its
private Sprite URL?

## Why move off the Durable Object

The Durable Object relay works in principle but cost more than it should:

- We own a one-author WebAssembly port of Tailscale (`tailnet/`). Its glue kept yielding real bugs
  (SSRF, ignored cancellation, reset cleanup, pooled sockets across resets, the re-vendoring path).
- The node exists only while the object is kept alive: a cron trigger, an alarm, and a start call
  on deploy. The first production deploy's cron trigger took ten minutes to fire.
- Workers have no UDP, so every packet goes through DERP (about 190 ms each way).
- Tailscale's errors are hidden inside the engine: production sat in `NeedsLogin` with no reason
  logged (2026-12-13).

Tailscale on the Brain Sprite stays rejected (ADR 0005): tailnet traffic neither wakes nor holds a
paused Sprite. A separate Machine only forwards to the Sprite URL, so requests still wake the Brain.

## Shape

- A Fly Machine (`shared-cpu-1x`, 256 MB, always on, one Machine, no public IP or services) runs
  `tailscaled` with state on a small volume or re-joining from a tagged auth key.
- `tailscale serve` terminates HTTPS on `opencode.<tailnet>.ts.net` with Tailscale's certificate
  and forwards to `127.0.0.1:<port>`. Serve strips client-supplied identity headers and sets
  `Tailscale-User-Login` for user devices only; tagged devices get none, sharees do
  ([Tailscale Serve docs](https://tailscale.com/kb/1312/serve#identity-headers)).
- A small Node server on localhost reuses `worker/src/relay-policy.ts` (`decide`, the credential
  check and their tests, including the property test) with the identity taken from those headers,
  and streams to the Brain's Sprite URL with the proxy-only token (SSE and the PTY WebSocket).
- The tag `tag:opencode-relay` and the tailnet policy from 2026-12-13 carry over unchanged.

## Cost (Fly docs, 2026-12-13)

`shared-cpu-1x` 256 MB always on: $2.19 per 30 days in `iad`/`ewr` (512 MB: $3.69); prices vary by
region. No dedicated IPv4 needed. The Free plan gives the personal organization $5 of usage a month
once a card is added, covering Machines, volumes, data transfer **and Sprites**; going over moves
the organization to Pay As You Go and bills the whole month. Only the personal organization can be
on the Free plan. ([pricing](https://fly.io/docs/about/pricing.md),
[Free plan](https://docs.fly.io/about/free-plan.md))

## Acceptance

- [ ] The node joins the tailnet tagged `tag:opencode-relay` and serves HTTPS on its MagicDNS name
      with a publicly trusted certificate.
- [ ] Only the owner's untagged devices get past identity; a tagged device and a bad credential are
      refused without a Brain request.
- [ ] SSE streams, the PTY WebSocket works, and pairing redemption works.
- [ ] With the Brain paused, the first request wakes it and succeeds.
- [ ] Latency per Brain request compared with ticket 74's figures (direct connection or DERP).
- [ ] Memory use measured; cost per month recorded for the chosen region and organization.
- [ ] The iOS OpenCode app works over Tailscale.

## Open

- Which Fly organization: the personal one on the Free plan shares its $5 with any Sprites there.
- Deployment: Alchemy has no Fly Machines resource we know of; `flyctl` from the Deploy workflow,
  or the Machines API, with a Fly token in `sprites-admin`.
- The auth key: production's relay is stuck in `NeedsLogin`, so the current `TAILSCALE_AUTHKEY`
  may be expired or used up. Prefer a tagged, reusable, pre-approved key.
- What leaves the repo once this works: `tailnet/`, `RelayNode`, the relay Worker, and the
  Cloudflare parts of the stack that only it uses. ADR 0006 gets a successor.
