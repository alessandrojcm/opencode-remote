# Sprites foundation

`@remote-opencode/sprites` wraps the Sprites API in the `Sprites` Effect service. Every
REST call goes through the Effect client generated from the Sprites 2 beta spec
(`@remote-opencode/sprites-api`, below), and exec through our own WebSocket exec client
(`ExecSocket`). It covers private creation with labels, inspection, listing,
destruction, exec, label replacement, start/stop, keep-awake leases, services,
checkpoints (create, list, delete) and fork, child tokens and org- or cluster-scoped
service grants. The generated Schemas validate every JSON response at the boundary;
the service projects them onto its own types (`SpriteInfo`, `ExecResult`, … in
`src/api.ts`) without exposing client handles or credentials. Nonzero command exits
are results; transport and API failures are redacted `SpritesError`s carrying at most
the API's machine-readable `code` (such as `sprite_name_prefix`), never its message
or cause.

Provide `Sprites.layer({ prefix: "sbx-", token: Redacted.make(secret) })` on the
Brain, and `brain-` for Worker Brain-management operations, with an `ExecSocket`
layer (below). These prefixes are also checked locally before named operations
(fork checks the source and the new name); list rejects cross-prefix results.
Cluster grants may only join Sprites inside the prefix: creating one checks both
names, listing a cluster returns only such grants, and deleting one first finds
it in that list (a cluster grant without its cluster is invalid). A minted child must stay
inside it too: a `namePrefix` under the policy prefix, or a `sprites` map naming
only Sprites under it (`*` needs the `namePrefix`). Org grants select by label and
are not prefix-checked. These local checks do not prove Fly's enforcement. There is
no environment-token fallback and nothing installs credentials in a Sandbox.

`Sprites` sits on the `SpritesSdk` service (the unrestricted platform, Effect
methods, upstream failures already redacted). `SpritesSdk.layer(token)` sends REST
through `FetchHttpClient` (the `FetchHttpClient.Fetch` in context when the layer is
built, so tests provide a fake `fetch`) and exec through the `ExecSocket` in context;
`SpritesSdk.layerTest({ sprites, exec })` is an in-memory organisation with leases,
services, checkpoints, grants and tokens. `Sprites.layerWithSdk({ prefix })` applies
the prefix policy over whichever one is provided, and `Sprites.layer(credential)` is
that over the production SDK. `test/service.test.ts` runs one contract suite against
both: the production layer through the offline API in `test/fake-sprites-api.ts`
(which answers bodies the generated Schemas accept) and in-memory exec sessions.

## Generated API client

`@remote-opencode/sprites-api` (`sprites-api/`) holds the vendored spec
`openapi/sprites-<version>.json`, the spec patches (`scripts/patches.ts`) and the
Effect generation script (`scripts/generate.ts`), which runs `@effect/openapi-generator`
(pinned to the repo's Effect, checked by `check:versions`) in its `httpclient` format:
Effect Schema types and an Effect `HttpClient` client. `src/api-version.ts` pins the
version in one place: the spec file, its download URL and the `Sprites-Api-Version`
header `Sprites` sends on every request, as the Sprites 2 docs require. The spec declares
that header as a required parameter of each operation; a patch removes it so the
generated calls don't repeat it.

- **Generated, never committed.** `src/generated/` is gitignored. The package's
  `build` and `typecheck` scripts generate it first, and `pnpm run verify` builds
  every workspace (`vp run -r build`, dependency order) before any consumer
  compiles or tests, so a fresh clone needs only `pnpm install` and `verify`. To
  regenerate by hand or refresh the spec:

  ```sh
  mise exec -- pnpm --filter @remote-opencode/sprites-api generate            # vendored spec
  mise exec -- pnpm --filter @remote-opencode/sprites-api generate --refresh  # re-download first
  ```

- A generator warning (a dropped or approximated operation) fails generation:
  patch the spec instead. Each patch first checks its gap is still there and fails
  with `SpecDrift` when it is not, so a refreshed spec that fixes a gap stops
  generation instead of being patched blindly.
- Oxlint and the formatter ignore the output (`vite.config.ts`), and `lint:effect`
  excludes it (`GENERATED_SOURCES` in `tooling/lint-effect.ts`, with its
  `effect-boundary` reason). `sprites-api/scripts` is scanned like product code.
- **Failed statuses.** `SpritesSdk` reads every response of status 400 or more
  before the generated decoders, keeping only its code: the API answers errors as
  `{"error":{"code":…}}`, `MessageError`, `Problem` or an NDJSON error line.
- **Streamed mutations.** Start, stop, services, checkpoint, fork and grant
  mutations answer NDJSON with HTTP 200 even when they fail. The patched spec makes
  the client return their bytes; the last line decides: `{"type":"error"}` (code
  under `error`, or at the top level for checkpoint create) becomes a
  `SpritesError`, and fork and grant results decode with the generated
  `ForkEvent`/`ServiceGrantEvent` Schemas.

Spec patches (`sprites-api/scripts/patches.ts`), the gaps verified live on
2026-12-08 (ticket 65):

- **Cluster-scoped grants are missing.** Patched in:
  `/v1/clusters/{cluster}/service-grants` (list, create) and
  `.../{service_name}/{id}` (get, patch, delete), a `cluster` grant scope and
  `cluster_id`. The create body is `{id, service_name, source_ref: <sprite>,
  target_ref: <sprite>/<service>}`; the target service must already exist
  (`invalid_service_ref` otherwise), `default/<sprite>` refs are rejected, and the
  grant answers with `scope: "cluster"` and `cluster_id`.
- **`POST /exec` declares only an octet-stream body.** The generator sends only
  JSON, multipart and form bodies, and the spec does not describe the JSON form's
  fields, so the HTTP form is removed; exec runs over the WebSocket (below).
- **`add_labels`/`remove_labels` are rejected** (400, `request must include
  url_settings or labels`) and removed, so the service exposes only `setLabels`,
  which replaces them; read with `get` first.
- **GET request bodies.** `list_sprites` and a few other GETs declare a JSON body
  repeating their query; the generator would require it and `fetch` refuses a GET
  body. Removed.
- **NDJSON 200 responses** are declared binary (events moved to `itemSchema`), as
  above; a response that also offers JSON keeps only the JSON.
- `keep-awake` is documented as full-access only, but accepts a child token with
  `start`/`stop` (ticket 61). Not patched.

## Exec

`SpritesSdk.exec` opens a non-TTY session on `GET /v1/sprites/{name}/exec` upgraded
to a WebSocket (each argument a `cmd`, `stdin=true`) and speaks its binary framing
(`src/exec.ts`): stream byte 0 stdin and 4 end of stdin (sent), 1 stdout, 2 stderr
and 3 exit status (received); text frames such as `session_info` are skipped. Exec's
optional `input` is sent as stdin frames, so a credential written to a Sprite never
appears in argv; `discardOutput` keeps only the exit status. Output is capped at
16 MiB and the session at `timeout` (30 seconds by default); every failure is a
redacted upstream `SpritesError`.

Standard WebSocket constructors cannot send `Authorization`, so dialling with the
token is the `ExecSocket` seam:

- `ExecSocket.layerWebSocket` (Node): `Socket.makeWebSocket` with the Bearer token
  as a handshake header, over the `Socket.WebSocketConstructor` in context. Provide
  `NodeSocket.layerWebSocketConstructor` from `@effect/platform-node`, which passes
  `headers` to Node's global (undici) `WebSocket` as its `WebSocketInit`.
- `ExecSocket.layerFetch` (workerd): an authenticated `fetch` upgrade through
  `FetchHttpClient.Fetch` (`redirect: "manual"`), accepting `Response.webSocket`
  and closing it with the session. Its body is cancelled unread on refusal.
- `ExecSocket.layerTest(respond)`: in-memory Sprites speaking the same framing.

`test/exec-contract.ts` is the one contract suite: `test/exec.test.ts` runs it
against `layerTest` and `layerWebSocket` (a recording constructor), and
`worker/test/sprites.test.ts` against `layerFetch` in workerd. The live smoke covers
the real handshake on Node and from the emitted workerd bundle. Nothing aliases or
shims the bundle: the package has no Node-only dependency.

## Token accounting

On Sprites 2 the platform counts for us: `tokenSelf()` returns `spritesCreated`
(every create and fork the presenting token made, failed ones included) and
`maxSprites`, the lowest `max_sprites` among its `CreateLimits` caveats (null
when nothing limits it; the root token has none). The remaining allowance is
`maxSprites - spritesCreated`; Fly enforces it, and a create beyond it fails
through the service as usual. Nothing keeps a local ledger: external token use and
ambiguous create outcomes would make it drift, and listing live Sprites cannot
reconstruct lifetime creations. Sprites 1 tokens report neither, so show no
allowance there.

The Brain's child token is minted with `max_sprites` (ticket 64), so it cannot mint
children itself; the root token mints and rotates it with `mintToken`/`revokeToken`
(`tooling/sprites-tokens.ts`). `tokens/self` also carries `expiresAt`, which the
Brain checks for its 30-day expiry warning.

`SpritesSdk.layerReloading(token)` reads the token before each call (the Brain
reads its token file), rebuilding the platform clients only when it changes, so a
rotated token applies without a restart.

## Verification

```sh
mise exec -- pnpm --filter @remote-opencode/sprites... build   # generates the client first
mise exec -- pnpm exec vp test run --project sprites
mise exec -- pnpm exec vp test run tooling/test/sprites-bundle.test.ts
```

The offline bundle test executes emitted JavaScript in workerd/Miniflare with an
injected outbound HTTP service. The opt-in live smoke creates a uniquely named
`sbx-ticket65-*`, checks REST and WebSocket exec on Node (stdin, stderr and a
nonzero exit, through `NodeSocket.layerWebSocketConstructor`) and REST and
fetch-upgrade exec from the emitted workerd bundle. It then holds and
releases a keep-awake lease, replaces labels, creates a TCP service, checkpoints
and forks, creates cluster and org grants, mints a child token, reads it back as
that child, revokes it and checks it is refused. Cleanup revokes, deletes and
destroys everything the run made, even on failure, and reports anything left.
It reads the root token `SPRITES2_TOKEN` and refuses any other kind:

```sh
mise exec -- fnox --no-daemon exec -- pnpm --filter @remote-opencode/sprites test:live
```

It consumes two
creation slots and real Sprite resources. Credentials travel only in memory; no
token is printed or written into the bundle, and failures print only the step and
`SpritesError` code. This checks our integration, not Fly's restricted-token
implementation. No Cloudflare deployment is needed. `test/live-smoke.ts` runs only
through this explicit command; automatic test discovery includes only
`test/**/*.test.ts`.
