# Sprites foundation

`@remote-opencode/sprites` wraps documented `@fly/sprites@0.2.3` operations in
the `Sprites` Effect service: private creation with labels, inspection, listing,
destruction and bounded Node exec. It trusts SDK result types and projects Sprite
data fields without exposing SDK handles or credentials. Nonzero command exits are results; transport failures
are redacted `SpritesError`s with no upstream message or cause.

Provide `Sprites.layer({ prefix: "sbx-", token: Redacted.make(secret) })` on the
Brain, and `brain-` for Worker Brain-management operations. These prefixes are
also checked locally before named operations; list rejects cross-prefix results.
The credential must be dashboard-restricted in production. The wrapper does not
inspect/mint tokens or prove Fly's enforcement. There is no environment-token
fallback and nothing installs credentials in a Sandbox.

`Sprites` sits on the `SpritesSdk` service (the unrestricted platform, Effect
methods, upstream failures already redacted). `SpritesSdk.layer(token)` wraps
`@fly/sprites`; `SpritesSdk.layerTest({ sprites, exec })` is an in-memory
organisation. `Sprites.layerWithSdk({ prefix })` applies the prefix policy over
whichever one is provided, and `Sprites.layer(credential)` is that over the
production SDK. `test/service.test.ts` runs one contract suite against both:
the production layer through a stubbed `globalThis.fetch` REST API, except exec,
which needs the SDK's WebSocket and is covered only by the live smoke.

`SpriteInfo` picks data fields from the SDK's `Sprite` type, preserving its
optional metadata. Exec returns the SDK's `ExecResult`, including string or
Buffer output. Neither result is revalidated with a duplicate runtime schema;
name/prefix policy checks remain independent of the SDK data model.

## workerd

Use the Worker's `spritesMetadataAlias()` in every Worker bundler/test config.
It replaces only the SDK's `client-signals.js` with constant version metadata,
removing its package-file read and host-process detection. Keep the constant
aligned with the exact SDK pin.

**Do not use `Sprites.exec` in workerd.** Its Node SDK transport supplies headers
to the WebSocket constructor. Use the `SpriteExec` service in `worker/src/sprites-exec.ts`
instead: its scoped `open` does an authenticated `fetch` upgrade (`SpriteExec.layer`,
which takes `FetchHttpClient.Fetch` from context), non-TTY binary framing, and close
on scope exit. `SpriteExec.layerTest` answers upgrades in memory. Callers must
handle stdout/stderr/exit frames and bound their receive work. This is not a
browser terminal API or a public gateway route.

## Token accounting

Local usage accounting is deferred until an authoritative usage source is
available. External token use and ambiguous create outcomes would make a local
ledger drift; listing live Sprites cannot reconstruct lifetime creations. Do not
derive or display a guessed remaining creation allowance. Fly enforces token
limits; failed operations remain errors through the service. Replacement is
manual in the dashboard; no runtime token-minting path exists.

## Verification

```sh
mise exec -- pnpm --filter @remote-opencode/sprites build
mise exec -- pnpm exec vp test run --project sprites
mise exec -- pnpm exec vp test run tooling/test/sprites-bundle.test.ts
```

The offline bundle test executes emitted JavaScript in workerd/Miniflare with an
injected outbound HTTP service. The opt-in live smoke creates a uniquely named
`sbx-ticket30-*`, checks SDK REST/exec on Node and REST/fetch-upgrade exec from
the emitted workerd bundle, then destroys it:

```sh
mise exec -- fnox --no-daemon exec -- pnpm --filter @remote-opencode/sprites test:live
```

It consumes a creation slot and real Sprite resources. Credentials travel only
in memory; no token is printed or written into the bundle. This checks our
integration, not Fly's restricted-token implementation. No Cloudflare deployment
is needed. `test/live-smoke.ts` runs only through this explicit command; automatic
test discovery includes only `test/**/*.test.ts`.
