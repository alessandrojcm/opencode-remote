---
status: superseded by 0007
supersedes: 0005
---

# Stock OpenCode clients reach the Brain through the User's tailnet; Cloudflare One and Access are removed

The User's devices reach the Brain over the same Tailscale tailnet the User already runs on their
laptop and phone. iOS runs one VPN at a time, so the Cloudflare One client of ADR 0005 pushed
Tailscale off the phone. A phone now reaches the Brain like this:

```text
OpenCode app ─ Tailscale ─ RelayNode (Durable Object, https://opencode.<tailnet>.ts.net)
  ─ cloudflare:sockets + TLS ─ private Sprite URL ─ Brain
```

- **The relay is a tailnet node in a Durable Object.** `@remote-opencode/tailnet` is a vendored
  copy of [tailnet-do](https://github.com/littledivy/tailnet-do): Tailscale's userspace client
  compiled to WebAssembly, which reaches Tailscale's coordination servers and DERP relays over
  outbound WebSockets. The object keeps its Tailscale identity in its storage and itself in memory
  with an alarm; a cron trigger starts it after a deploy or an eviction. The Worker has no public
  route.
- **Waking stays with the Sprite URL.** Tailscale on the Brain itself was rejected in ADR 0005
  because tailnet traffic neither wakes nor holds a paused Sprite. Here the node is outside the
  Sprite and forwards to the private Sprite URL with the proxy-only token, as the relay Worker
  did, so a request still wakes the Brain.
- **Who gets in is decided by the tailnet identity.** Each request carries the caller's Tailscale
  identity (WhoIs). The relay admits only devices of `TAILNET_OWNER` without tags, then requires
  the OpenCode credential exactly as before (Brain password or pairing session token, with
  OpenCode's single-use routes exempt). Tailnet ACLs are a further layer.
- **The relay is a tagged node.** It advertises `tag:opencode-relay` when it registers, so it is
  no user's device and its node key does not expire. The tailnet policy defines the tag (owned
  by `autogroup:admin`) and lets only members' devices start connections; tagged devices only
  answer. Set in the admin console on 2026-12-13, not managed by the stack.
- **HTTPS on the MagicDNS name.** The node gets a Let's Encrypt certificate for
  `opencode.<tailnet>.ts.net` through Tailscale and terminates TLS itself, so the apps see a
  publicly trusted certificate. Plain HTTP over WireGuard was rejected by the User.
- **Streaming is ours.** tailnet-do's `serve`/`serveHTTPS` buffer whole bodies and cannot pass a
  WebSocket upgrade. The vendored package adds a Go `httputil.ReverseProxy` behind the TLS
  listener, over `cloudflare:sockets` with Go's TLS, so SSE and the PTY WebSocket stream. JS
  decides each request; Go moves the bytes.
- **Fully vendored.** The package's `go/vendor` holds every Go dependency with Tailscale's
  patches applied, so the build is offline and applies nothing. Go is pinned in `mise.toml`; CI
  builds the engine. tailnet-do has one author and no releases, so we own the copy.

Decided by the User on 2026-12-13, after the [tailnet relay spike](../../.scratch/remote-opencode/issues/74-tailnet-relay-spike.md):
over the tailnet the node served a verified certificate, pairing, SSE and a PTY WebSocket, and
woke a paused Brain (12.7 s). A Brain request took about 240 ms against about 190 ms through
Cloudflare One, almost all of it the DERP hop.

## Considered options

- **Keep Cloudflare One (ADR 0005).** Works, but displaces Tailscale on iOS.
- **Run both.** Rejected by the User: Cloudflare One and Access are removed in the same change.
- **Tailscale on the Brain, Brain always awake.** Simplest, but about $16–20 a month per GB of
  memory and a never-ending hold.
- **An always-on relay machine on the tailnet** (a small Fly Machine or a home server). Works with
  stock `tailscaled` and `tailscale serve`, but adds a host to run and patch.
- **Tailscale Funnel.** Public, so it loses the device gate.

## Consequences

- The Access applications, policies and device enrollment are deleted from the stack; the Access
  Organization's delete is a no-op, so its Cloudflare One settings stay in the account. The
  Worker's custom domain is detached. `ACCESS_*` and `CLOUDFLARE_ZONE_ID` inputs go away;
  `TAILSCALE_AUTHKEY` (reusable, pre-approved) and `TAILNET_OWNER` come in.
- Tailscale auth keys expire after at most 90 days. The key is used only when the node has no
  stored identity, so losing the Durable Object's state after that needs a new key.
- Workers have no UDP, so tailnet traffic always goes through a DERP relay; there is no direct
  WireGuard path. The DERP region is not chosen by measurement.
- Enabling HTTPS on the tailnet publishes the node and tailnet names in Certificate Transparency
  logs.
- Revocation: removing the device from the tailnet, or the login from `TAILNET_OWNER`, cuts it off;
  the OpenCode session token is still revocable only by rotating the Brain password.
- The full OpenCode API stays reachable from a paired device, as ADR 0005 accepted.
- The 29.7 MB engine (about 7 MB gzipped) ships in the relay Worker, within the Workers Paid size
  limit.
- Still unmeasured: CPU and Durable Object duration costs, certificate renewal when it becomes
  due, and recovery time after a confirmed eviction.
