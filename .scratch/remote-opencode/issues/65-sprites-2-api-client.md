# Cover the Sprites 2 API in `@remote-opencode/sprites`

Type: task
Status: resolved
Blocked by: None
Spec: [Effect architecture](../../../docs/agents/effect-architecture.md)

## Outcome

`@remote-opencode/sprites` can call the Sprites 2 operations the rework needs (tokens, service grants, services, keep-awake, checkpoint/fork, labels) through typed calls. The existing exec paths keep working.

## Context

Ticket 61 found ([evidence](../research/sprites-2-spike.md#1-clients)):

- **`@fly/sprites` 0.2.5 works against a Sprites 2 org unchanged.** The repo's live smoke passed: Node SDK and the workerd `SpriteExec`. It has no beta version and doesn't cover Sprites 2's new endpoints. `fs/read` is gone.
- **Hey API (`@hey-api/openapi-ts` 0.99.0)** generates 83 typed operations from `https://api.sprites.dev/openapi.json?version=beta-2026-12-01`. Requirements and gaps:
  - TypeScript 6.x (it crashes on 7) and `importFileExtension: ".ts"`.
  - The spec declares only an octet-stream body for `POST /exec`, so JSON exec needs a per-call override.
  - `/v1/clusters/{cluster}/service-grants` works but isn't in the spec.
  - `keep-awake` is documented as full-access only but accepts a child token with `start`/`stop`.
- A Sprites 2 org doesn't need the `Sprites-Api-Beta` header. Send it anyway with generated calls, to pin the beta API.

## Scope

- Vendor the pinned beta spec and generate a client into `sprites/`, with a script to regenerate it. Pin the spec version in one place.
- Patch or wrap the spec gaps above, and verify cluster-scoped grants before using them.
- Expose the new operations through the `Sprites` service with our own types (Effect seam, `layer`/`layerTest`, one contract test). Don't add a second, untyped client.
- Keep `@fly/sprites` for exec unless the generated client covers WebSocket exec. Move off it only with evidence.
- Decide whether Hey API output can pass the repo's lint/anti-slop rules, or needs an ignore with an `effect-boundary` note.

## Acceptance

- [x] Generated client checked in or generated in the build, and covered by `pnpm run typecheck`.
- [x] The contract test covers the new operations over `layerTest`.
- [x] The live smoke is extended to mint and revoke a child token, create a grant and fork, then destroy, in a Sprites 2 org.
- [x] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [30](30-sprites-and-rpc-foundation.md), [sprites/README.md](../../../sprites/README.md).

## Comments

### 2026-12-08

Done on branch `65-sprites-2-api-client` (stacked on `60-stale-credential-lock`). See [sprites/README.md](../../../sprites/README.md#generated-api-client).

- **Client:** `sprites/src/generated/` from Hey API 0.99.0 over the vendored `sprites/openapi/sprites-beta-2026-12-01.json`; `sprites/scripts/generate-api.ts` (`generate:api`, `--refresh` re-downloads) patches the spec first. `sprites/src/api-version.ts` pins the version for the spec file, URL and `Sprites-Api-Beta` header. TypeScript stays at 6.0.3. Checked in and covered by `typecheck`; Oxlint/format ignore it and `lint:effect` excludes it with an `effect-boundary` reason.
- **Service:** `SpritesSdk`/`Sprites` gained `setLabels`, `start`, `stop`, `keepAwake`/`getKeepAwake`/`releaseKeepAwake`, `putService`/`getService`, `checkpoint`, `fork`, `mintToken`/`revokeToken`/`tokenSelf`, and `createGrant`/`listGrants`/`deleteGrant` (org label selectors or cluster Sprite refs), with our own types. `SpritesError` now carries the API's error `code` (never its message). Prefix policy covers the new named operations, fork targets, cluster grants and minted children. Exec and Sprite CRUD stay on `@fly/sprites`.
- **Spec gaps (verified live):** cluster grants are patched into the spec (body `{id, service_name, source_ref: <sprite>, target_ref: <sprite>/<service>}`; the target service must exist; `default/`-prefixed refs are rejected). Generated exec is unused, so the octet-stream body gap doesn't bite. New: the spec's `add_labels`/`remove_labels` are rejected (400 `request must include url_settings or labels`), so only replacing `setLabels` is exposed.
- **Tests:** one contract suite over `SpritesSdk.layerTest` and `SpritesSdk.layer` with the offline API `sprites/test/fake-sprites-api.ts` (NDJSON-at-200 failures included).
- **Live smoke** against `alessandro-cuppari-sprites-2`, run twice: `LIVE_SMOKE_NODE/WORKER/SPRITES2=passed`. It minted a child token (read back as the child, revoked, then refused), created cluster and org grants, checkpointed and forked, and destroyed everything; `LIVE_SMOKE_CLEANUP_REMAINING=none`. An independent check afterwards found no Sprites, grants or ticket-65 tokens in the org.

### 2026-12-08 (review rework)

The User reviewed PR #27 and rejected three things: the Hey API generator, non-Effect generation scripts, and keeping `@fly/sprites`. Their decisions, now on branch `65-effect-sprites-api` (stacked on `66-sandbox-templates-by-fork`):

- **Generator:** `@effect/openapi-generator` 4.1.0 (matching the Effect pin; `check:versions` enforces it), `httpclient` format: Effect Schema types and an Effect `HttpClient` client. Hey API, its script and config are gone.
- **Own package, nothing generated in git:** `@remote-opencode/sprites-api` (`sprites-api/`) holds the vendored spec, the patches and the Effect generation script (`scripts/generate.ts`, `scripts/patches.ts`, scanned by `lint:effect`). `src/generated/` is gitignored; the package's `build` and `typecheck` generate it first, and `verify` builds every workspace before consumers compile. Proven from a clean state: generated output and every `dist/` deleted, then `pnpm install --frozen-lockfile && pnpm run verify`.
- **Spec patches** (each checks its gap is still there, else `SpecDrift`): cluster service grants added; `POST /exec` removed (octet-stream only, JSON fields undocumented, and the generator sends no binary bodies); `add_labels`/`remove_labels` removed; JSON bodies on GETs removed (the generator required them and `fetch` refuses them); NDJSON 200 mutation responses declared binary, so the client returns their bytes and `Sprites` decodes the final event (`{"type":"error"}` → `SpritesError`). The generator's `httpclient` format decodes only JSON, binary and SSE: unpatched, every NDJSON 200 failed as an unexpected status. Failed statuses are read before the generated decoders, keeping only the code.
- **`@fly/sprites` removed.** REST goes through the generated client. Exec is our own WebSocket client in `sprites/src/exec.ts` (non-TTY framing, stdin frames for `input`, `discardOutput`), with the `ExecSocket` seam: `layerWebSocket` (Node: `NodeSocket.layerWebSocketConstructor` passes `headers` to Node's global undici `WebSocket`), `layerFetch` (workerd fetch upgrade, moved from the Worker's `SpriteExec`), `layerTest`. One contract (`sprites/test/exec-contract.ts`) runs against all three (`layerFetch` in workerd). `worker/sprites-alias.ts`, `sprites/src/metadata.ts` and `worker/src/sprites-exec.ts` are deleted; Config recovery uses `Sprites.exec(…, { discardOutput: true })`.
- **Types:** `SpriteInfo` and `ExecResult` (`stdout`/`stderr` strings, `exitCode`) are our own in `sprites/src/api.ts`. The `Sprites` interface is unchanged apart from the optional `ExecOptions.discardOutput`; consumers now provide an `ExecSocket` layer.
- **Live:** the smoke passed against `alessandro-cuppari-sprites-2` (`LIVE_SMOKE_NODE/WORKER/SPRITES2=passed`, Node exec with stdin, stderr and exit 3; `LIVE_SMOKE_CLEANUP_REMAINING=none`).
- **Brain live drivers** (moved off `@fly/sprites`'s file write to base64 over exec stdin): `templates-by-fork.ts` (`suiteExit=0`, two Sandboxes forked from the template, child refused after revoke) and `sprites-internal.ts` (`suiteExit=0`, 20 tests over the internal network). Both destroyed everything they made; a separate listing afterwards found no `s2-t63-`, `t66` or `sbx-ticket65-` Sprites and no grants.
- `mise exec -- pnpm run verify`: 619 passed, 5 skipped, check clean.
