# Gateway Worker

The Control plane is a relay ([ADR 0005](../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)):

```text
OpenCode app ─ Cloudflare One client ─ Access ─ this Worker ─ private Sprite URL ─ Brain
```

The stock OpenCode clients reach the Brain's full OpenCode API through it. There is no route
allowlist, no Project authorization at the edge and no product UI; the Worker serves nothing
of its own except `/api/healthz` and `/api/recovery/config`. The runtime is an Effect
`HttpRouter` with request-scoped `WorkerEnv` bindings.

## Authentication

Every path, `/` included, passes three checks before anything reaches the Brain:

1. **Access**, at Cloudflare's edge: the relay hostname's Access application admits only the
   owner's enrolled device (owner email plus the Gateway posture rule, so traffic must arrive
   through the Cloudflare One client). The organization's Cloudflare One authentication lets that
   client's session stand in for a browser login and answers non-browser requests without one
   with 401. Without the client, Access answers and the Worker never runs.
2. **The Access assertion**, re-verified by the Worker on every request (`src/access-jwt.ts`):
   RS256 against the team's public keys, the application audience, issuer and required expiry.
   Missing or invalid assertions get 401; unavailable configuration or keys get 503.
   `AccessKeys` is built once per isolate and shares only completed public key data per team
   issuer (bounded, fresh for one hour). Every certificate fetch, timeout and wait runs in the
   request that needs it; no pending fetch, fiber or promise is shared. An unknown `kid` on keys
   over a minute old makes one request claim the refresh; concurrent requests poll for its
   completed keys (bounded by the 10 s fetch limit). A failed refresh fails closed (503) and blocks
   further refreshes for a minute.
3. **The OpenCode credential** (`src/opencode-credential.ts`): the Brain password, or the 30-day
   session token a pairing link issues, sent as Basic `opencode:<secret>` or OpenCode's
   `auth_token` query (which wins, as in OpenCode). Session tokens are checked like
   `ServerAuth.verifySession` in `@opencode/server` 2.4.3; re-check that when bumping the OpenCode
   pin. A missing, wrong, expired or tampered credential gets OpenCode's own 401 body
   (`UnauthorizedError`) without a Brain request.

Requests OpenCode itself admits without its credential, because it validates their single-use
code or ticket, skip check 3 but not 1 and 2: `GET /auth/connect/<code>` (pairing redemption),
ticketed `/api/pty/<id>/connect`, `/api/experimental/persistent-pty/<id>/connect` and
`/api/experimental/client-mcp`, and `OPTIONS` preflights.

## Relay

`BrainRelay` (`src/brain-relay.ts`) forwards the request to `BRAIN_ORIGIN`, the Brain's private
Sprite URL, through `FetchHttpClient.Fetch`:

- the verified OpenCode secret moves to `auth_token` (Fly's proxy owns `Authorization`), and any
  caller-supplied `auth_token` is replaced; the Sprite bearer, `BRAIN_RELAY_TOKEN`, goes in
  `Authorization`. On Sprites 2 it is a child token with only `proxy` on the Brain Sprite: it
  opens the Brain's private URL, is refused on every other Sprite's URL and cannot exec
  ([ticket 64](../.scratch/remote-opencode/issues/64-sprites-2-scoped-tokens.md)). The relay
  never falls back to `BRAIN_SPRITE_TOKEN`;
- cookies, `cf-*`, `x-forwarded-*`, `x-real-ip` and `host` headers are dropped;
- request bodies, responses (SSE included) and WebSocket upgrades stream through unbuffered,
  redirects are not followed, and nothing is replayed after a failure;
- responses keep the Brain's status and body, lose `Set-Cookie` and are `Cache-Control: no-store`;
  an unreachable Brain is a generic 502.

A request to the Sprite URL wakes a paused Brain and an open connection keeps it awake, which is
why the relay targets the Sprite URL rather than a tunnel
([research](../.scratch/remote-opencode/research/sprite-private-network-wake.md)).

**The full OpenCode API is reachable from a paired device**, including Sessions on the Brain's
own disk (`/srv/brain`), next to its credentials. ADR 0005 accepts this.

Automatic URL-bearing traces and invocation logs are disabled because Cloudflare's fetch spans
include `url.full`/`url.query`, which would retain `auth_token`. The relay logs only the method,
path (pairing codes replaced by `:code`), status and duration; never queries, headers, bodies or
upstream errors. See [production provisioning](../infra/README.md).

## Config repo recovery

`POST /api/recovery/config` is out-of-band recovery for a Brain that cannot boot, so it cannot be
a Brain tool. It needs Access and the OpenCode credential, accepts only an empty body and no
query, and runs one fixed command (`brain/bin/brain-recover.mjs`) on the operator-configured
`BRAIN_SPRITE_NAME` using `BRAIN_SPRITE_TOKEN`, a separate exec-capable token (the relay's
proxy-only token cannot exec). Before exec, the Sprites metadata API must resolve
that name to the configured `BRAIN_ORIGIN`; the name must have the `brain-` prefix and is never
derived from the URL. It does not call OpenCode or expose arbitrary exec. Exec or restart failures
are generic and may have an unknown outcome; never retry automatically. An empty
`BRAIN_SPRITE_NAME` or `BRAIN_SPRITE_TOKEN` disables it. From an enrolled device:

```sh
curl -X POST -u "opencode:<password or session token>" https://opencode.alessandrojcm.dev/api/recovery/config
```

See [Brain recovery](../brain/README.md#config-repos-and-recovery).

## Pairing

`mise exec -- fnox --no-daemon exec -- pnpm run pair` (`tooling/pair.ts`) asks the Brain for a
single-use pairing code through its Sprite URL and prints
`https://opencode.alessandrojcm.dev/auth/connect/<code>` (5 minutes) to paste into the OpenCode
app's server field. It reads the Brain from `.dogfood/state.json` and the password from the Brain
Sprite. For the Sprites 2 Brain the relay now serves, set `DOGFOOD_ORG=alessandro-cuppari-sprites-2
DOGFOOD_TRANSPORT=sprites-internal`; it then reads `.dogfood/sprites-2/state.json` and uses `SPRITES2_TOKEN`. The app redeems the link through the relay and keeps the 30-day session token; revoking
it means rotating the Brain password.

## Local commands

```sh
mise exec -- pnpm run build
cp worker/.dev.vars.example worker/.dev.vars
mise exec -- pnpm --filter @remote-opencode/worker dev --port 8787
```

The example contains a deliberately public **test-only** Ed25519 key. It is accepted only with
`GATEWAY_MODE=local` on a loopback hostname; production ignores all `LOCAL_JWT_*` bindings. There
is no authentication-disabled mode.

```sh
TOKEN=$(mise exec -- node tooling/test/token.ts)
curl -H "Cf-Access-Jwt-Assertion: $TOKEN" http://localhost:8787/api/healthz
mise exec -- pnpm --filter @remote-opencode/worker typecheck
mise exec -- pnpm --filter @remote-opencode/worker test
```

To exercise the relay, add `BRAIN_ORIGIN`, `BRAIN_RELAY_TOKEN` and `BRAIN_PASSWORD` to the
ignored local `.dev.vars` using your secret provider.

The tests run in workerd with real JWT verification and replace the transport at
`FetchHttpClient.Fetch`, not by mocking internal modules. They cover Access and credential
rejection, a session token issued by OpenCode itself, credential-free exemptions, SSE streaming and
cancellation, body streaming (including zero-byte streams), WebSocket frames and failure
projection. Cloudflare One, Access on the real zone and a real Brain need the checks in
[ticket 56](../.scratch/remote-opencode/issues/56-production-relay-and-pairing.md).

Control plane exec runs through `Sprites.exec` with `ExecSocket.layerFetch` (an authenticated
`fetch` upgrade; workerd's WebSocket constructor cannot send `Authorization`). Its contract runs here
in workerd ([Sprites](../sprites/README.md#exec)).
