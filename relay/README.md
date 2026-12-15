# Relay

The Control plane is a node on the User's tailnet ([ADR 0007](../docs/adr/0007-tailnet-relay-on-a-fly-machine.md)):

```text
OpenCode app ─ Tailscale ─ tailscale serve (https://opencode.<tailnet>.ts.net, Fly Machine)
  ─ relay on 127.0.0.1:8080 ─ HTTPS ─ private Sprite URL ─ Brain
```

The stock OpenCode clients reach the Brain's full OpenCode API through it. There is no route
allowlist, no Project authorization at the edge and no product UI.

## The Machine

One always-on Fly Machine (`shared-cpu-1x`, 256 MB, `lhr`) in the Sprites organization, declared by
the stack ([`infra/relay.ts`](../infra/relay.ts)). It has no public services or addresses.
`start.sh` starts `tailscaled` (userspace networking) with its state on the volume at
`/var/lib/tailscale`, joins as `TS_HOSTNAME` tagged `TS_TAG`, configures `tailscale serve` for
HTTPS on 443 to `127.0.0.1:8080`, and runs the relay. The node joins with
`TAILSCALE_OAUTH_CLIENT_SECRET` (as `TS_AUTHKEY`) only when the volume holds no state; Tailscale
accepts an OAuth client secret as an auth key for tagged nodes, and it does not expire.

The image (`Dockerfile`) is `node:26.12.0-alpine` with Tailscale 1.106.5's binaries and the
self-contained `dist/main.mjs`. The Deploy workflow builds it and pushes it to GHCR.

## Authentication

Each request is decided by `decide` (`src/relay-policy.ts`) before anything reaches the Brain:

1. **The tailnet identity.** `tailscale serve` passes the caller's login in
   `Tailscale-User-Login`. It strips that header from what clients send and sets it only for user
   devices, so tagged devices have none. The login must be `TAILNET_OWNER`; anyone else gets 401.
   The header is trustworthy only because the relay listens on `127.0.0.1`: nothing but Serve can
   reach it. The tailnet policy also keeps tagged devices from starting connections.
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
relay itself after check 1, and `GET /pair` (below) is handled by the relay after check 1 alone.

Missing or malformed settings (`BRAIN_ORIGIN`, `BRAIN_RELAY_TOKEN`, `BRAIN_PASSWORD`,
`TAILNET_OWNER`) make every request a 503; the relay never runs open.

## Forwarding

A forwarded request goes to `BRAIN_ORIGIN`, the Brain's private Sprite URL (`src/server.ts`):

- the verified OpenCode secret moves to `auth_token` (Fly's proxy owns `Authorization`), and any
  caller-supplied `auth_token` is replaced; the Sprite bearer, `BRAIN_RELAY_TOKEN`, goes in
  `Authorization`. It is a child token with only `proxy` on the Brain Sprite
  ([ticket 64](../.scratch/remote-opencode/issues/64-sprites-2-scoped-tokens.md));
- cookies, `Tailscale-*`, `cf-*`, `x-forwarded-*`, `forwarded`, `x-real-ip` and `host` headers
  are dropped, and hop-by-hop headers are the proxy's own;
- bodies and server-sent events stream both ways, and WebSocket upgrades are spliced through;
- responses keep the Brain's status and body, lose `Set-Cookie` and are `Cache-Control: no-store`;
  an unreachable Brain is a bare 502, and nothing is replayed after a failure.

A request to the Sprite URL wakes a paused Brain. The relay logs one line per forwarded request
(route label, status, duration) and never queries, headers, bodies or upstream errors.

## Pairing

Type `opencode.alessandrojcm.dev` in a browser on a device with Tailscale on:

1. The `PairRedirect` Worker on that hostname ([`infra/pair-redirect.ts`](../infra/pair-redirect.ts))
   302s to `<RELAY_ORIGIN>/pair`, which resolves only on the tailnet.
2. The relay checks the tailnet identity, then spends its own Brain password on a single-use
   pairing code (`POST /api/pair` on the Brain, 5 minutes).
3. A phone (an `iPhone`, `iPad`, `iPod` or `Android` user agent) gets a 302 to the OpenCode app's
   pairing deep link, `opencode-ios://pair?code=…&url=<RELAY_ORIGIN>&name=Brain`, which the app
   redeems without a browser fetching (and spending) the code. The Android app registers that
   scheme (`OpenCodePairingLink.deepLinkURL` in anomalyco/opencode-android).
4. Any other browser gets a page showing `<RELAY_ORIGIN>/auth/connect/<code>` with a Copy button,
   to paste into the desktop app's **Add server**. The desktop app registers `opencode://` but
   handles no pairing link on it (checked in 2.5.1 and upstream `dev`), so there is no deep link
   to send. The page shows the link as text, never as an `href`: a browser that followed it would
   spend the code on the web app. It also offers the deep link, because iPadOS Safari reports a
   Mac user agent.

Every load of `/pair` mints a fresh code, and the code never reaches the logs. A Brain refusal
or a malformed reply is a bare 502 (`Pairing failed`); an unreachable Brain is a 502 too.

`mise exec -- fnox --no-daemon exec -- pnpm run pair` (`tooling/pair.ts`) is the fallback from a
Mac: it asks for a code through the Brain's Sprite URL and prints `<RELAY_ORIGIN>/auth/connect/<code>`
and a QR code for the app's scanner. `RELAY_ORIGIN` is in `infra/relay-origin.ts`.

## Local commands

```sh
mise exec -- pnpm --filter @remote-opencode/relay build      # dist/main.mjs
mise exec -- pnpm --filter @remote-opencode/relay test
docker build --platform linux/amd64 -t remote-opencode-relay relay   # after build
```

The tests cover the policy (including a tear property test), and the server against an
in-process fake Brain: refusals without a Brain request, forwarding, streaming, WebSocket splicing,
a refused upgrade, an unreachable Brain and missing settings.
