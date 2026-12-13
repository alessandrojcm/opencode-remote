# Relay Worker

The Control plane is a node on the User's tailnet ([ADR 0006](../docs/adr/0006-stock-opencode-clients-through-the-users-tailnet.md)):

```text
OpenCode app ─ Tailscale ─ RelayNode (Durable Object, https://opencode.<tailnet>.ts.net)
  ─ cloudflare:sockets + TLS ─ private Sprite URL ─ Brain
```

The stock OpenCode clients reach the Brain's full OpenCode API through it. There is no route
allowlist, no Project authorization at the edge and no product UI. The Worker itself has no route:
its `fetch` answers 404, and its cron trigger (every minute) starts the node after a deploy or an
eviction and logs the node's state and certificate expiry.

## The node

`RelayNode` (`src/index.ts`) extends `TailnetObject` from [`@remote-opencode/tailnet`](../tailnet/README.md),
our vendored copy of tailnet-do. It joins the tailnet as `TS_HOSTNAME` with `TS_AUTHKEY` the first
time, then keeps its Tailscale identity in Durable Object storage and stays in memory with a 20 s
alarm. It serves HTTPS on port 443 with a Let's Encrypt certificate for its MagicDNS name, through
the package's streaming proxy (`proxyHTTPS`): bodies, server-sent events and WebSocket upgrades
pass through unbuffered. Workers have no UDP, so tailnet traffic always goes through a DERP relay.

## Authentication

Each request is decided by `decide` (`src/relay-policy.ts`) before anything reaches the Brain:

1. **The tailnet identity.** The caller's device must belong to `TAILNET_OWNER` and carry no tags.
   Anyone else gets 401. Tailnet ACLs are a further layer outside this repository.
2. **The OpenCode credential** (`src/opencode-credential.ts`): the Brain password, or the 30-day
   session token a pairing link issues, sent as Basic `opencode:<secret>` or OpenCode's
   `auth_token` query (which wins, as in OpenCode). Session tokens are checked like
   `ServerAuth.verifySession` in `@opencode/server` 2.4.3; re-check that when bumping the OpenCode
   pin. A missing, wrong, expired or tampered credential gets OpenCode's own 401 body
   (`UnauthorizedError`) without a Brain request.

Requests OpenCode itself admits without its credential, because it validates their single-use
code or ticket, skip check 2 but not 1: `GET /auth/connect/<code>` (pairing redemption), ticketed
`/api/pty/<id>/connect`, `/api/experimental/persistent-pty/<id>/connect` and
`/api/experimental/client-mcp`, and `OPTIONS` preflights. `GET /api/healthz` is answered by the
node itself after check 1.

Missing or malformed bindings (`BRAIN_ORIGIN`, `BRAIN_RELAY_TOKEN`, `BRAIN_PASSWORD`,
`TAILNET_OWNER`) make every request a 503; the relay never runs open.

## Relay

A forwarded request goes to `BRAIN_ORIGIN`, the Brain's private Sprite URL:

- the verified OpenCode secret moves to `auth_token` (Fly's proxy owns `Authorization`), and any
  caller-supplied `auth_token` is replaced; the Sprite bearer, `BRAIN_RELAY_TOKEN`, goes in
  `Authorization`. On Sprites 2 it is a child token with only `proxy` on the Brain Sprite: it
  opens the Brain's private URL, is refused on every other Sprite's URL and cannot exec
  ([ticket 64](../.scratch/remote-opencode/issues/64-sprites-2-scoped-tokens.md));
- cookies, `cf-*`, `x-forwarded-*`, `forwarded`, `x-real-ip` and `host` headers are dropped;
- responses keep the Brain's status and body, lose `Set-Cookie` and are `Cache-Control: no-store`;
  an unreachable Brain is a bare 502, and nothing is replayed after a failure.

A request to the Sprite URL wakes a paused Brain (12.7 s in ticket 74's check); the proxy's idle
pooled upstream connection does not keep it awake.

**The full OpenCode API is reachable from a paired device**, including Sessions on the Brain's
own disk (`/srv/brain`), next to its credentials. ADR 0005 accepted this and ADR 0006 keeps it.

The relay logs only its decisions (route with pairing codes replaced by `:code`, outcome) and the
proxy's line per forwarded request (route, status, duration); never queries, headers, bodies or
upstream errors. Automatic traces and invocation logs stay off.

## Pairing

`mise exec -- fnox --no-daemon exec -- pnpm run pair` (`tooling/pair.ts`) asks the Brain for a
single-use pairing code through its Sprite URL and prints
`<RELAY_ORIGIN>/auth/connect/<code>` (5 minutes) to paste into the OpenCode app's server field,
with Tailscale on. `RELAY_ORIGIN` is in `infra/relay-origin.ts`. The app redeems the link through
the node and keeps the 30-day session token; revoking it means rotating the Brain password.

## Local commands

```sh
mise exec -- pnpm --filter @remote-opencode/tailnet build
mise exec -- pnpm --filter @remote-opencode/worker build
mise exec -- pnpm --filter @remote-opencode/worker typecheck
mise exec -- pnpm --filter @remote-opencode/worker test
```

There is no local dev server: a running node joins the tailnet as a device. The tests run the
policy in workerd and cover identity and credential rejection, session tokens issued the way
OpenCode issues them, the credential-free exemptions, header stripping, the `auth_token` move and
log labels. Streaming, HTTPS and waking were checked live in
[ticket 74](../.scratch/remote-opencode/issues/74-tailnet-relay-spike.md).

Control plane exec runs through `Sprites.exec` with `ExecSocket.layerFetch` (an authenticated
`fetch` upgrade; workerd's WebSocket constructor cannot send `Authorization`). Its contract runs here
in workerd ([Sprites](../sprites/README.md#exec)).
