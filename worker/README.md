# Gateway Worker

The Control plane serves the public static PWA and relays authenticated,
allowlisted requests to the Brain's private Sprite URL. The runtime is an
Effect `HttpRouter` with request-scoped `WorkerEnv` bindings; Pty upgrades use
plain `fetch` and return the native WebSocket response without terminating or
buffering its frames.

The User-only `/api/brain/brain.config/{status,attach,sync,blueprints,customizations}`
POST routes are explicitly admitted by the Brain RPC relay and always target `/srv/brain`.
They reject query parameters and unexpected input keys; attachment additionally requires a
credential-free GitHub HTTPS URL. They do not authorize arbitrary RPCs or agent tools.

The named `brain.secrets` routes are similarly limited to `list`, `set`, `remove`,
`tokenStatus` and `replaceToken`. Named Secret `list`/`set`/`remove` inputs require the canonical
directory of an explicitly selected Project; the Worker authorizes it through the Brain and
the Brain validates the Sandbox repository before touching that Project's encrypted `fnox.toml`.
Unscoped calls fail; there is no global Config repo fallback. System `tokenStatus`/`replaceToken`
remain separate and accept no Project directory. Responses contain names or status, not Secret
values. These are backend operations; Settings UI and Blueprint runtime injection remain deferred.
Authenticated named Config RPCs expose the unverified boot candidate and explicit User checkpoint
confirmation. `POST /api/recovery/config` accepts only an empty body and no query, verifies Access
and same-origin mutation protection, and runs one fixed recovery command on the operator-configured
`BRAIN_SPRITE_NAME` using `BRAIN_SPRITE_TOKEN`. Before exec, the Sprites metadata API must resolve that
name to the configured `BRAIN_ORIGIN`; both bindings are required and the API name is never derived
from the URL. It does not call OpenCode or expose arbitrary exec. The Brain name must have the
`brain-` prefix. Exec or restart failures are generic and may have an
unknown outcome; never automatically retry. Provisioning must set `BRAIN_SPRITE_NAME` explicitly.

## Authentication and public boundaries

- `/api/healthz`, `/api/oc/*`, `/api/brain/*` and `/auth/login` verify
  `Cf-Access-Jwt-Assertion`. Production uses the Access team's public RSA keys,
  RS256, the application audience, issuer and required expiry. Missing/invalid
  assertions return 401; unavailable configuration or keys return 503.
- `AccessKeys` is built once with the isolate's handler and shares only
  completed public key data per team issuer (bounded, fresh for one hour).
  Every certificate fetch, timeout and wait runs in the request that needs it;
  no pending fetch, fiber or promise is shared. Missing or stale keys are
  fetched by each request that finds them so. An unknown `kid` on keys over a
  minute old makes one request atomically claim the refresh; concurrent
  requests poll for its completed keys (bounded by the 10 s fetch limit). A
  cancelled refresher releases its claim; a failed one fails closed (503) and
  blocks further refreshes for a minute. Assertions and authorization
  decisions are verified on every request.
- The PWA must send exactly `X-Requested-With: XMLHttpRequest` on fetches, the
  value Cloudflare Access documents for answering an expired session with 401
  instead of redirecting to login HTML. SSE uses `fetch`, not `EventSource`.
  Mutations require a same-origin `Origin` or that exact marker; WebSocket
  handshakes require a same-origin `Origin`.
- The Worker takes its public origin from each request URL (the custom domain;
  `workers.dev` is disabled), so there is no `APP_ORIGIN` binding. The public
  origin is an infrastructure constant in `infra/stack.ts`.
- `/auth/login?returnTo=<relative destination>` redirects back after Access
  sign-in. External URLs and reserved namespaces are not return destinations.
- Static assets and SPA deep links are public. Unknown API/auth/OAuth paths,
  including reserved roots and alternate spellings, never become API proxies.
  The public MCP callback remains an explicit 404 until ticket 40 implements
  pending-state validation. No private data or credentials are embedded in the
  shell; no private/offline service-worker cache is introduced here.
- Every protected response is `Cache-Control: no-store`. Browser cookies,
  assertion headers and caller-supplied credentials never reach the Brain.

## Relay contract

Set `@opencode/client`'s base URL to `/api/oc`: its `/api/session` operation
becomes `/api/oc/api/session`. The hand-written policy is
[`src/gateway-policy.ts`](src/gateway-policy.ts), not the client/RPC schema:
each admitted route names its operation and path parameters.
It admits the initial Session slice: Project discovery, model/agent selection,
Project command/skill discovery, Session creation/read/prompt/command/compact/shell/interrupt,
messages, permission/form replies, Files/Changes/revert, Project shell and transient Pty operations.
Prompt and command attachments are limited to inline data or canonical `file:` URIs inside the
selected Working copy; a file mention cannot read the Brain's local disk.

All Project/Session operations require one `location[directory]` query value,
including operations for which the upstream client does not normally send it.
Its canonical form (`isCanonicalDirectory` in `@remote-opencode/contracts`) is
shared with the Brain.
The PWA's fetch adapter must add this selected Working copy directory. The
Brain's private `brain.gateway/authorize` RPC checks its current Sandbox routes
and, for Session operations, that Session's exact authoritative Location. There
is no Worker-owned Project registry. Session listing is also constrained to
that directory. A continued listing's `cursor` is decoded with upstream's `Session.ListCursor`
codec and must be scoped to exactly that directory; project-scoped, unscoped
and other-directory cursors are refused, because OpenCode filters by the
cursor alone. Session creation cannot inherit or substitute a Brain Location;
Pty creation permits only the Sandbox's default shell, not an arbitrary
executable, argv or environment. Shell commands are created with the Working
copy as cwd. A Project Location can also hold Ptys and shell commands whose cwd
is elsewhere (a Session's tool chooses its own), so listing, status, output
paging, resizing, connecting and removal require an existing Pty or shell whose
reported cwd is exactly that directory.

Only `POST /api/brain/brain.task/holds` exposes a Brain plugin method. It takes
`{"input":{}}` and is fixed to `/srv/brain`. `brain.gateway/authorize` itself is
internal, not browser-callable. Configuration/credential/admin APIs, arbitrary
RPC, pairing, Session relocation and persistent-Pty administration are denied.
Tickets 36–46 must add their named methods deliberately when implemented.

`BrainRelay` and `BrainRpc` add the server-side Sprite bearer and OpenCode's
base64 `opencode:<password>` `auth_token` server-side. Redirects are never
followed. Errors discard authenticated URLs and upstream messages/headers;
successful responses copy only the content type and stream the body. SSE
cancellation closes its upstream body. The relay is stateless: a client can
retry after a transient Brain failure; it does not replay mutations or promise
that a transient Pty process survives a Brain restart.

Prefer separately restricted runtime bearers; the initial deployment's
User-approved reuse of a broader Sprite credential is recorded in the
[provisioning inputs](../infra/README.md#provisioning-inputs). Runtime alias names
alone do not establish a prefix boundary.

Bodyless mutations are accepted whether workerd supplies a null body or a
zero-byte stream. Only non-empty bodies require `application/json` and a JSON
object; all bodies remain bounded to 1 MiB and subject to route-specific key
and ownership checks. Tests must exercise empty streams through the Worker
handler, not just construct a null-body Request.

Automatic URL-bearing traces/invocation logs are deliberately disabled because
Cloudflare's fetch spans include `url.full`/`url.query`, which would retain the
OpenCode password. Do not log authenticated URLs, raw errors, headers or bodies.
See [production provisioning](../infra/README.md) for the Alchemy plan and inputs.

## Local commands

```sh
mise exec -- pnpm run build
cp worker/.dev.vars.example worker/.dev.vars
mise exec -- pnpm --filter @remote-opencode/worker dev --port 8787
```

The example contains a deliberately public **test-only** Ed25519 key. It is
accepted only with `GATEWAY_MODE=local` on a loopback hostname; production ignores
all `LOCAL_JWT_*` bindings. There is no authentication-disabled mode.

```sh
TOKEN=$(mise exec -- node tooling/test/token.ts)
curl -H "Cf-Access-Jwt-Assertion: $TOKEN" http://localhost:8787/api/healthz
mise exec -- pnpm --filter @remote-opencode/worker typecheck
mise exec -- pnpm --filter @remote-opencode/worker test
```

To exercise the relay, add `BRAIN_ORIGIN`, `BRAIN_SPRITE_TOKEN` and
`BRAIN_PASSWORD` to the ignored local `.dev.vars` using your secret provider.
That Brain must run this repository's emitted server and `brain.gateway` plugin,
not stock `opencode serve`, and have a provisioned routed Project/Sandbox.

The tests run in workerd with real JWT verification and replace transport at
`FetchHttpClient.Fetch`, not by mocking internal modules. They prove SSE
stream/cancellation, Pty frame forwarding, route/scope rejection and credential
handling. Actual Cloudflare Access sign-in, real-zone deployment, real-Sprite
SSE/Pty and restart recovery still need the production checks listed in ticket 33.

SvelteKit owns the frontend build. Preserve `publicDir: "../pwa/build"` in the
Worker Vite config: the Cloudflare plugin does not consume Wrangler's input
`assets.directory` for its client build. The Sprites metadata alias is shared
by build/test; use `SpriteExec`, not the SDK's Node WebSocket transport, for
future dedicated Control plane exec operations ([Sprites](../sprites/README.md)).
