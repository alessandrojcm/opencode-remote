# Gateway Worker

`@remote-opencode/worker` is the Cloudflare gateway and static asset host. It runs
in workerd, serving the built [PWA](../pwa/README.md) and eventually forwarding
allowlisted requests to the Brain's private Sprite URL.

## Current implementation

- Serves static assets and SPA deep links through the `ASSETS` binding.
- Provides `/api/healthz`, a local signed-JWT compatibility probe. It returns
  503 without configuration, 401 for an invalid token, and a shared health
  response for a valid token.
- Returns 404 for other requests under `/api/`, `/auth/` and `/oauth/`; these
  paths do not fall back to the application shell.
- Executes handler, authentication and deep-link tests inside workerd.

`src/index.ts` is an Effect `HttpRouter` app turned into a web handler once per
isolate with `HttpRouter.toWebHandler`. Workers only pass `env` to each `fetch`,
so the `export default { fetch }` adapter (the file's one `effect-boundary`)
provides it per request as the `WorkerEnv` service in the handler's context.
Routes read bindings from `WorkerEnv`, not `process.env`. A missing or malformed
local JWT configuration is a tagged error mapped to 503; a failed verification
maps to 401.

This is not production Cloudflare Access integration. There is no Brain proxy,
OAuth callback, Preview routing, move/rebuild orchestration or deployment yet.

Ticket 30 adds unexposed server-side foundations: `BrainRpc` uses the pinned
OpenCode Effect client, fixes control calls at `/srv/brain`, and keeps Project
arguments explicit. Sprite URL Bearer auth and OpenCode's base64
`opencode:<password>` `auth_token` are separate. Redirects are not followed, and
errors discard upstream URLs/messages so neither credential reaches a caller.
The future gateway allowlist must remain hand-written, not generated from RPC
definitions. No product route or secret binding is enabled by this foundation.

The build/test configs share the SDK metadata alias. See the
[Sprites transport instructions](../sprites/README.md) before using exec:
workerd must use the `SpriteExec` service, not the Node SDK's WebSocket
constructor.

## Responsibilities and boundaries

The Worker will enforce sign-in and the explicit proxy allowlist, retain gateway
credentials, and handle operations that must work while the Brain is absent.
It must not become a second source of truth for Projects, Sessions, Secrets or
other product records; those belong to the Brain.

SvelteKit owns the frontend build. The Vite config exposes `../pwa/build` as
`publicDir`, since the Cloudflare plugin does not use the input Wrangler
`assets.directory` for its client build. Preserve that wiring. The Vite Task
`build` depends on the PWA build; it is not a package.json build script.

## Local commands

Run from the repository root after the [initial setup](../README.md#setup):

```sh
mise exec -- pnpm run build
cp worker/.dev.vars.example worker/.dev.vars
mise exec -- pnpm --filter @remote-opencode/worker dev --port 8787
```

The example configuration contains a deliberately public **test-only** JWT key.
Never trust it in production. See the root
[authentication probe instructions](../README.md#local-authentication-probe) for
making signed requests. The development server serves the built PWA, not its
live Svelte source.

```sh
mise exec -- pnpm exec vp run @remote-opencode/worker#build
mise exec -- pnpm --filter @remote-opencode/worker typecheck
mise exec -- pnpm --filter @remote-opencode/worker test
```

Typechecking regenerates the ignored `worker-configuration.d.ts` from Wrangler
configuration. Run root `pnpm run verify` for the complete pipeline. No command
above deploys resources; deployment infrastructure belongs to ticket 33.
