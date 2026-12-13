# Tailnet node

A Tailscale node inside a Cloudflare Durable Object, used by the relay Worker
([`worker/`](../worker/README.md)) to put the Brain on the User's tailnet
([ADR 0006](../docs/adr/0006-stock-opencode-clients-through-the-users-tailnet.md)).

This is a vendored copy of [tailnet-do](https://github.com/littledivy/tailnet-do) (MIT, see
`LICENSE`): Tailscale's userspace client compiled to WebAssembly, which talks to Tailscale's
coordination servers and DERP relays over outbound WebSockets. We own it now; there is no
upstream sync.

## Provenance

- tailnet-do `main` at 2026-11-13, plus [PR #3](https://github.com/littledivy/tailnet-do/pull/3)
  (HTTPS on the node's MagicDNS name, head `7b47a732`). Its original README is
  `upstream/tailnet-do-README.md`.
- Tailscale at `upstream/TAILSCALE_COMMIT`, with `upstream/patches/tailscale/*.patch` (tailnet-do's four).
- Ours: `go/proxy.go` and `proxyHTTPS` in `src/index.js`, a streaming reverse proxy
  (`serve`/`serveHTTPS` buffer whole bodies and cannot pass a WebSocket upgrade); `serveTLS`
  split out of `serveHTTPS` in `go/main.go`; header and idle timeouts on the tailnet-port servers
  (`newFrontServer`); `hostDial` honouring its context; `Tailnet.close`
  and `Tailnet.start` keyed by Durable Object id, so a reset object stops the node it replaces
  (workerd never settles the reset instance's I/O, so that close is best effort and not
  awaited); the scripts. The TypeScript declarations the relay uses are in
  `worker/src/tailnet.d.ts`.

## Layout

- `go/` is the engine. `go/vendor/` holds every Go dependency the build uses, with Tailscale's
  patches already applied, so the build is offline and applies nothing. The one gap is
  `tailscale/web-client-prebuilt/build/` (Tailscale's prebuilt web admin UI), which the root
  `.gitignore` drops; `ts_omit_webclient` in `go/tags.txt` compiles that package out.
- `src/` is the JS library. `src/tailnet.wasm` is the build output (gitignored);
  `src/wasm_exec.js` comes from the Go toolchain and must match it.
- `upstream/` is what re-vendoring needs: the Tailscale pin, the patches and `revendor.sh`.

## Commands

Go is pinned in the root `mise.toml`.

```sh
pnpm --filter @remote-opencode/tailnet build     # src/tailnet.wasm from go/vendor
pnpm --filter @remote-opencode/tailnet test:go   # engine tests, under Node (also in verify)
tailnet/upstream/revendor.sh                     # after changing the pin, a patch or go.mod
tailnet/upstream/test-patches.sh                 # the patches' own tests, after revendor.sh
```

`revendor.sh` downloads Tailscale into `upstream/tailscale` (gitignored), applies the patches
and regenerates `go/vendor`; commit `go/vendor`, `go.mod` and `go.sum` afterwards.

## The proxy

`proxyHTTPS(port, decide)` serves HTTP/1.1 behind TLS with the node's Let's Encrypt
certificate. `decide(request, who)` gets the method, URL, headers and the caller's tailnet
identity, never the body, and returns `{ forward }` or `{ respond }`. A forward goes through
`httputil.ReverseProxy` over `cloudflare:sockets` with Go's TLS and Mozilla's roots
(`x509roots/fallback`, since js/wasm has no system roots), so bodies, server-sent events and
WebSocket upgrades stream. Responses lose `Set-Cookie` and get `Cache-Control: no-store`; an
upstream failure is a bare 502 and is not logged, because its error can carry the URL.
