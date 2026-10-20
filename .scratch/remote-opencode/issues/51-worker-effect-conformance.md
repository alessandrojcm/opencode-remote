# Make the Worker entrypoint and Sprites exec conform to the Effect architecture rules

Type: task
Status: resolved
Blocked by: none
Spec: [Effect architecture](../../../docs/agents/effect-architecture.md)

## Outcome

`worker/src` follows [Effect architecture](../../../docs/agents/effect-architecture.md), which
turns `mise exec -- pnpm run verify` green. This is the last part of
[ticket 50](50-effect-architecture-conformance.md). Ticket 50 handed the Worker entrypoint to
[ticket 33](33-access-gateway-and-deployment.md), but ticket 33 is blocked by 30 and 32, and
`verify` shouldn't stay red until then. Fix it here; ticket 33 then builds its gateway on top of
the Effect handler.

## Context

- Ticket 50 is done everywhere else and uncommitted (the User decides placement). Its comment and
  `docs/agents/effect-architecture.md` describe the conventions it set. Read both first, then
  load the `effect` skill. Look up every API in `node_modules/effect/src` (for example
  `src/http/HttpRouter.ts` `toWebHandler`, `src/http/HttpServerResponse.ts` `schemaJson`), not
  from memory.
- `verify` today: versions, build and typecheck pass; **`lint:effect` fails with exactly 3
  findings, all in `worker/src/index.ts`**:
  - `:6` `effect-no-promise`: `async fetch(request, env)`
  - `:23` `effect-no-run`: `Effect.runPromise(Effect.sync(...))`
  - `:25` `effect-no-sync-schema`: `Schema.decodeUnknownSync(Health)`
- Run on their own, tests (167 passed, 1 skipped) and `vp check` pass.
- **Not caught by lint:** `worker/src/sprites-exec.ts` `openSpriteExec(credential, name, argv,
  fetch = globalThis.fetch)` still has the optional `fetch` injection parameter that ticket 50's
  acceptance says is gone. `worker/test/sprites.test.ts` and
  `worker/test/fixtures/sprites-bundle.ts` pass a fake `fetch` through it.
- Nearest patterns to copy:
  - `worker/src/brain-rpc.ts` (ticket 50): `BrainRpc.layer` provides `FetchHttpClient`,
    `layerTest` is in memory, and tests provide `FetchHttpClient.Fetch`. One contract suite
    runs against both in `worker/test/brain-rpc.test.ts`.
  - `brain/src/server.ts` (ticket 50): `/healthz` as an `HttpRouter` route encoded with
    `HttpServerResponse.schemaJson(Health)`.
- Current behaviour, pinned by `worker/test/worker.test.ts` (runs in workerd through
  `cloudflare:workers`):
  - `GET /api/healthz` returns 503 when `LOCAL_JWT_JWKS`/`ISSUER`/`AUDIENCE` are missing, 401
    for a missing, forged, expired or wrong-audience `Cf-Access-Jwt-Assertion` (EdDSA,
    `createLocalJWKSet`), otherwise 200 `{"service":"worker","status":"ok"}`.
  - `/api/*`, `/auth/*` and `/oauth/*` return 404; everything else goes to `env.ASSETS.fetch`
    (the SvelteKit shell).
- Test JWT fixtures: `tooling/test/jwt.ts` (public test key; never trusted in production).

## Steps

1. **Worker handler.** Rewrite `worker/src/index.ts` as an Effect HTTP app:
   - routes with `HttpRouter`, turned into a web handler with `HttpRouter.toWebHandler`;
   - the JWT check as an Effect: `jose` inside `Effect.tryPromise`, the JWKS JSON validated
     with `Schema.fromJsonString` rather than `JSON.parse`, missing configuration as a tagged
     error mapped to 503, a failed verification mapped to 401;
   - `Health` encoded with an Effect codec;
   - assets passed through as a route that calls `env.ASSETS.fetch` (wrapped with
     `Effect.tryPromise` or an equivalent).

   Read `env` through Effect (for example a service or `Config` built from the request's
   `env`), not `process.env`. Only the `export default { fetch }` adapter is a boundary: mark it
   `// effect-boundary: the Workers fetch export` and keep it to translation. Build the web
   handler once, not per request, if `env` allows it; if `env` is only available per request,
   say how you handled that.
2. **Sprites exec seam.** Remove the `fetch` parameter from `openSpriteExec`. Give the exec
   upgrade the same shape as `BrainRpc`: either a `Context.Service` with a production Layer
   over `globalThis.fetch` and an alternative Layer, or take `fetch` from a provided service.
   Run one contract suite against both (prefix guard and malformed argv refused before any
   upgrade, redacted handshake errors). Update `worker/test/sprites.test.ts` and
   `worker/test/fixtures/sprites-bundle.ts` to provide Layers. Keep `sprites/README.md`'s
   workerd guidance accurate (`openSpriteExec` is the workerd transport) and update it if the
   API name changes.
3. **Sweep.** Search `worker/` (src and test) for any other `async`, `Effect.run*`,
   `*Sync` codec, optional injection parameter or `ReturnType<typeof make…>` service shape. Fix
   each one or justify it in a comment.
4. **Verify**, all through `mise exec --`:
   - `pnpm --filter @remote-opencode/brain build` (Brain tests read `brain/dist`)
   - `pnpm run verify`: it must reach and pass `test` and `check`
   - `pnpm run lint:effect`: **0 findings**
5. **Records.**
   - Tick the remaining acceptance boxes in ticket 50 and resolve it (the Brain part needs no
     more work). Ticket 31 resolves only after the User decides where ticket 50's work lands.
   - Update `worker/README.md` if the handler structure it describes changed.
   - No commits: everything stays uncommitted until the User says where it lands.

## Acceptance

- [x] `mise exec -- pnpm run verify` passes end to end, and `lint:effect` reports 0 findings.
- [x] The only `effect-boundary` marker in `worker/src/index.ts` sits on the `export default
      { fetch }` adapter, and its reason names the Workers fetch export.
- [x] `worker/test/worker.test.ts` still passes unchanged in behaviour: 503, 401 cases, 200
      body, 404 prefixes, the static shell for deep links.
- [x] `openSpriteExec` (or its replacement) has no optional `fetch` parameter; its behaviour
      is chosen by the Layer provided, with one contract suite run against both Layers.
- [x] Ticket 50 is resolved (ticket 33 already points here).

## Comments
- 2026-10-20: Done in the working tree, uncommitted. `verify` passes (175 passed and 1 skipped, as before, in 20 files) and `lint:effect` reports 0 findings. Ticket 50 is resolved.

## Answer

- **Handler.** `worker/src/index.ts` builds its web handler once per isolate with `HttpRouter.toWebHandler` (logger off, exact matching: case-sensitive, no trailing- or duplicate-slash folding, as `pathname === "/api/healthz"` did). Workers only pass `env` to each `fetch`, so the routes read a `WorkerEnv` service and the `// effect-boundary: the Workers fetch export` adapter passes `Context.make(WorkerEnv, env)` as the handler's per-request context. Building at module scope works in workerd.
- **Routes.** `* /api/healthz` verifies the local JWT (`jose` in `Effect.try`/`Effect.tryPromise`) and answers with `HttpServerResponse.schemaJson(Health)`. A missing setting or a JWKS that fails `Schema.fromJsonString` is `LocalJwtUnconfigured` → 503; a failed verification is `Unauthorized` → 401. One `* *` fallback answers 404 under `/api/`, `/auth/` and `/oauth/` and otherwise passes the request to `env.ASSETS.fetch` (in `Effect.tryPromise`, returned with `HttpServerResponse.raw`). The fallback checks the prefix itself because the router's `/api/*` also matches `/api`, which used to reach the shell.
- **Behaviour changes.** A malformed JWKS was 401 (the old `JSON.parse` sat inside the `try`); it is now 503. The JWKS schema accepts only public Ed25519 OKP keys, the only keys the EdDSA-only probe can use, so a schema-valid but unusable key set is also 503. HEAD responses lose their body through Effect's response conversion.
- **Exec.** `openSpriteExec(…, fetch?)` became `SpriteExec` with `open(credential, name, argv)`: `layer` reads `FetchHttpClient.Fetch` (the platform `fetch` by default; `HttpClient` hides the raw `Response` and so `Response.webSocket`), and `layerTest(respond)` answers upgrades in memory. Both share the prefix guard, argv validation, socket accept/close and redaction. `worker/test/sprites.test.ts` runs one contract (guard and malformed argv refused before any upgrade, redacted refusal, binary output and close with scope) against both, plus Layer-specific header/redirect and non-101 tests. The bundle fixture provides `SpriteExec.layer`; its `fetch` export is marked as a boundary.
- **Sweep.** No other `async`, `Effect.run*`, `*Sync` codec, optional injection parameter or `ReturnType<typeof make…>` shape remains in `worker/src`. In `worker/test` they remain only as Vitest test bodies, fake `fetch` implementations and the runner boundary; each test file's header comment says so.
