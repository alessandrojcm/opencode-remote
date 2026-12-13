# Relay the Brain over the User's tailnet from a Durable Object

Type: prototype
Status: claimed
Blocked by: None
Branch: `spike/tailnet-relay`

## Question

Can a Cloudflare Durable Object that is a node on the User's Tailscale tailnet take over from
Cloudflare One and Access ([ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md))
as the only way into the Brain? It must still wake a paused Brain through its Sprite URL, and the
stock OpenCode apps must reach it over HTTPS on its MagicDNS name.

The User wants this so the phone and the laptop use the same VPN: iOS runs one VPN at a time, so the
Cloudflare One client currently displaces Tailscale.

## Why a Durable Object

ADR 0005 rejected Tailscale because tailnet traffic neither wakes nor holds a paused Sprite
([research](../research/sprite-private-network-wake.md)). Tailscale on the Brain would force it to
stay awake. A plain Worker can't be a tailnet node: there's no process between requests, no UDP, and
it can't listen. [tailnet-do](https://github.com/littledivy/tailnet-do) (MIT) works around that. It
runs Tailscale's userspace client compiled to WASM inside a Durable Object, talks to Tailscale's
coordination servers and DERP relays over outbound WebSockets, keeps itself loaded with a 20 s alarm,
and stores its Tailscale state in Durable Object storage. Each incoming connection comes with the
caller's identity (`loginName`, node, tags). The object would sit on the tailnet and forward to the
Sprite URL, the same way the relay does today.

## What tailnet-do lacks as of `main` (2026-11-13)

- **Streaming.** `serve()` buffers whole request and response bodies (`io.ReadAll` in
  `go/main.go`, `arrayBuffer()` in `src/index.js`), so OpenCode's SSE event stream would hang.
  WebSocket upgrades (PTY) aren't supported at all. `listen()` hands over raw TCP with identity.
- **HTTPS.** It's on `main` only through open
  [PR #3](https://github.com/littledivy/tailnet-do/pull/3) (`aihumin:pr/https`, head `7b47a732`).
  That PR links ACME, gets a Let's Encrypt certificate for `<hostname>.<tailnet>.ts.net` through
  `LocalBackend.GetCertPEM`, stores it in Durable Object storage and backs off on failures. It was
  tested live under `wrangler dev` only, never deployed, and its `serveHTTPS` is buffered like
  `serve`.
- **Maturity.** One author, no release, carrying its own patches against a pinned Tailscale
  submodule. The WASM file is 29 MB raw and 6.7 MB gzipped, which fits under the Workers Paid
  10 MB compressed limit.

## Decisions (User, 2026-12-13)

- **Vendor it.** The tailnet-do source (Go engine, JS library, Tailscale patches) plus PR #3 goes
  into this repository as our own code, built from source. Don't commit the WASM file, just as
  `sprites-api/` isn't committed. Use the Go toolchain pinned through mise.
- **HTTPS is required.** The apps connect to `https://<node>.<tailnet>.ts.net` with a publicly
  trusted certificate. Plain HTTP over WireGuard isn't acceptable.

## Design sketch

- **Terminate TLS in the Go engine** with PR #3's certificate, and offer `http/1.1` over ALPN.
- **Proxy in Go:** `httputil.ReverseProxy` whose `http.Transport` dials through the host's
  `cloudflare:sockets` hook (on js/wasm, setting `DialContext` bypasses the fetch transport) and
  does TLS to the Sprite URL host. ReverseProxy already flushes `text/event-stream` straight away
  and passes `101 Switching Protocols` through, which covers SSE and the PTY. The alternative, a
  hand-written HTTP/1.1 proxy in JS on top of `listen()`, is a fallback if this doesn't work in WASM.
- **Port the relay's rules** from `worker/src/`: header stripping, moving the credential to
  `auth_token`, the Sprite bearer (`BRAIN_RELAY_TOKEN`), no-store, the credential-free exemptions
  for pairing and PTY tickets, and credential-safe logging. Checking the OpenCode credential at the
  edge stays, so bad credentials never wake the Brain. The Access JWT check becomes: the caller's
  `whois` login is the owner's, and tagged devices are refused. Tailnet ACLs are a second layer.
- **Pairing:** `tooling/pair.ts` prints `https://<node>.<tailnet>.ts.net/auth/connect/<code>`.

## Acceptance

- [x] The Durable Object joins the User's tailnet using an auth key held in fnox. (Same identity
      after a redeploy: not confirmed, see Results.)
- [x] `curl https://<node>.<tailnet>.ts.net/...` from the laptop verifies the certificate without
      `-k`. (Restart reusing the stored certificate: not confirmed.)
- [x] With the Brain paused, the first request through the node wakes it and succeeds.
- [ ] The stock OpenCode iOS app, with Tailscale as its only VPN, pairs, streams a Session (SSE)
      and opens a terminal (PTY WebSocket). Pairing, SSE and the PTY WebSocket pass from the
      laptop (curl and Node); the iOS app is still to do.
- [ ] A device logged in as anyone else, or a tagged device, gets 401 and causes no Brain request.
      Without Tailscale, the hostname doesn't resolve or connect. Code path only; no second
      identity was available to test with.
- [ ] Measured: latency per request compared with the ~190 ms of the Cloudflare One path, time to
      recover after a redeploy, CPU per TLS handshake on deployed Workers, and Durable Object
      duration per month.

## Production (User, 2026-12-13)

After the spike the User decided to ship it, through the normal Deploy workflow:

- **Track it as a package and fully vendor it.** `tailnet/` (`@remote-opencode/tailnet`) holds
  tailnet-do with PR #3 and our proxy; `go/vendor` carries every Go dependency with the Tailscale
  patches applied, so nothing is downloaded or patched at build time. `upstream/revendor.sh`
  regenerates it. Go 1.27.5 is pinned in `mise.toml` and installed by CI.
- **Replace Cloudflare One now**, not alongside it. `worker/` is the relay (`RelayNode`, a cron
  trigger, `src/relay-policy.ts`); the Access JWT code and tests are gone. The stack keeps the
  `Gateway` Worker, detaches its custom domain and deletes the Access apps and policies.
  [ADR 0006](../../../docs/adr/0006-stock-opencode-clients-through-the-users-tailnet.md)
  supersedes 0005.
- **A reusable auth key** in the `sprites-admin` secret `TAILSCALE_AUTHKEY`, plus `TAILNET_OWNER`.
  The node is `opencode.tail74bef5.ts.net` (`infra/relay-origin.ts`).

Not deployed yet: it ships with the next push to `main` once the two secrets exist.

## Results (2026-12-13)

Run from spike code that has since become the product (see Production below). Deployed as Worker
`tailnet-relay-spike` (no public route) with node `opencode-relay-spike.tail74bef5.ts.net` and a
spike-only 7-day `proxy` token for `brain-main` (expires 2026-12-20). The production relay was
untouched.

- **Streaming proxy:** `go/proxy.go` puts `httputil.ReverseProxy` behind PR #3's TLS listener
  (HTTP/1.1 only). Upstream is TCP through `cloudflare:sockets` with Go's TLS and the Mozilla
  root bundle (`x509roots/fallback`; js/wasm has no system roots). JS decides per request
  (identity, OpenCode credential, target URL and headers); Go streams. The WASM is 29.7 MB raw,
  6.8 MB gzipped.
- **HTTPS:** a Let's Encrypt (YE1) certificate for the MagicDNS name, issued on first start,
  verifies with plain curl.
- **Identity and credential:** the owner's laptop is admitted; no credential gets OpenCode's 401
  without contacting the Brain.
- **Pairing:** `RELAY_ORIGIN=… pnpm run pair` gives a link whose redemption through the node
  returned a session token.
- **SSE:** `/api/event` delivered `server.connected` and then each 15 s heartbeat as it was sent.
- **PTY WebSocket:** a terminal opened in 952 ms (new TLS connection) and echoed a command back
  in 232 ms.
- **Wake:** with `brain-main` `warm`, the first request through the node took 12.7 s and
  returned 200; the Brain went `running`. The proxy's idle pooled upstream connection (90 s) did
  not keep the Brain awake: it went `warm` about 30 s after the last request.
- **Latency:** 240 ms per Brain request on a reused connection (about 190 ms on the Cloudflare
  One path), 192 ms for the node's own `/api/healthz`, 0.6–0.8 s on a new connection (TLS to the
  node). `tailscale ping` shows 193 ms via DERP `hel` and no direct connection, which is
  expected: Workers have no UDP. The DERP hop is nearly all the latency; the Brain leg is about
  50 ms.
- **Redeploy:** polling `/api/healthz` every 2 s for 76 s after a redeploy saw no failure. It's
  unclear whether the object restarted in that window.

Not measured yet: CPU per TLS handshake and Durable Object duration on deployed Workers, how
long recovery takes after a confirmed eviction, and certificate reuse after a restart.

## Open questions

- Can the node's home DERP region be chosen (netcheck can't measure without UDP), and would
  `locationHint` for the Durable Object near the User cut latency?

- What does Tailscale's renewal look like for a certificate that becomes due on its own (PR #3
  didn't test this)? How should the node report an expiring certificate?
- How to vendor the Tailscale tree: a git submodule (check how GitButler handles one), or `go mod`
  with the patches applied at build time.
- Enabling HTTPS on the tailnet publishes the node and tailnet names in Certificate Transparency
  logs. The User should confirm that's acceptable.
