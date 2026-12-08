# Remote OpenCode

Scaffold for a static SvelteKit PWA, Cloudflare gateway Worker and Node-hosted
Brain. Product behaviour and production OpenCode embedding are not implemented yet. See
the [spec](.scratch/remote-opencode/spec.md) and
[delivery backlog](.scratch/remote-opencode/delivery.md).

## Setup

Install [mise](https://mise.jdx.dev/), then from the repository root:

```sh
mise install node pnpm
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm run verify
```

Mise owns global tooling. Node is the runtime for both the Brain and development
tooling; pnpm is the only package manager. Use `pnpm install`, `pnpm run` and
`pnpm exec`. Vite+ is pinned locally; no global `vp` or Bun installation is
required. Existing Fly/fnox mise entries remain for research.

## Workspaces

| Directory                           | Responsibility                                                          |
| ----------------------------------- | ----------------------------------------------------------------------- |
| [`pwa/`](pwa/README.md)             | SvelteKit static SPA; browser code only                                 |
| [`worker/`](worker/README.md)       | Gateway and static asset host in workerd                                |
| [`brain/`](brain/README.md)         | Loopback Node server; future embedded OpenCode/runtime                  |
| [`fs-agent/`](fs-agent/README.md)   | Public, self-contained Sandbox filesystem agent and shared RPC contract |
| [`contracts/`](contracts/README.md) | Runtime-neutral Effect schemas; emitted ESM and declarations            |
| [`sprites/`](sprites/README.md)     | Shared Sprites Effect service and Node/workerd transport verification   |
| `tooling/`                          | Dependency alignment checks, smoke tests and JWT fixtures               |
| `infra/`                            | Reserved for the Cloudflare Alchemy stack in ticket 33                  |

Contracts, Sprites and the fs agent build before consumers. The Worker build depends on the PWA build and
copies its output as static assets. Build before tests/typechecks on a fresh
install:

```sh
mise exec -- pnpm run build
mise exec -- pnpm run typecheck
mise exec -- pnpm run test
mise exec -- pnpm run check
```

`check` combines Vite+ formatting, linting and type-aware checks. `typecheck`
also runs Svelte diagnostics and regenerates Worker runtime/binding types.
Separate `lint`, `format`, `format:check` and `check:versions` scripts are
available. Historical research and existing agent configuration are outside
the product formatter's scope.

## Development

### Persistent SSH/TUI dogfood environment

`mise exec -- pnpm run dogfood:plan` previews an operator-managed Brain and one
Sandbox for developing this repository. `dogfood:apply` runs verification before
provisioning persistent Sprites; `dogfood:verify` checks the authenticated routed
runtime. See [dogfood setup, SSH access and recovery](tooling/dogfood/README.md)
for credentials, ownership state, costs and remaining acceptance limits. These
commands do not change the production Cloudflare gateway.

### Local development

Use `mise exec -- pnpm run dev` for integrated local development. The root
runner builds the Worker and its workspace dependencies, starts the emitted
gateway Worker in local workerd on an ephemeral loopback port, then starts the
PWA on `http://localhost:5173` with API/auth/OAuth and `/cdn-cgi` requests
routed through that gateway. The PWA child receives only the gateway URL and ordinary non-secret
environment variables; Brain and Sprite credentials remain in the local
gateway process.

By default the runner connects to the existing persistent `brain-dogfood` in
`alessandro-cuppari` (override the target with `DOGFOOD_ORG` and
`DOGFOOD_BRAIN`). It reads `SPRITE_TOKEN` from the current environment or
`mise`/`fnox`, asks the Sprite CLI for that Brain's private URL, and reads its
existing Brain password. It does not create, restart, destroy, or import
anything into Sprites. To use another existing Sprite Brain, set all of
`BRAIN_ORIGIN`, `BRAIN_SPRITE_TOKEN`, and `BRAIN_PASSWORD`; partial overrides
fail rather than silently selecting the dogfood Brain. Credentials are held in
memory as local workerd bindings and are never written to `.dev.vars`, argv,
Vite's environment, or logs.

The frontend is one Node process using Vite's API; do not wrap it in a nested
`pnpm exec vp dev` process. Vite+'s CLI wrapper creates another process group,
which can outlive the gateway after Ctrl+C. Both listeners close on SIGINT/SIGTERM;
`PWA_DEV_PORT` optionally overrides the strict frontend port for parallel local runs.

The frontend-only workflow is still available as
`mise exec -- pnpm run dev:frontend`; it does not provide a gateway backend, so
API requests are not expected to work there.

For the gateway serving the **built** PWA (separate from the integrated dev
workflow):

```sh
cp worker/.dev.vars.example worker/.dev.vars
mise exec -- pnpm exec vp -C worker dev --port 8787
```

Rebuild the PWA to update the shell served by the Worker. Run the Brain
separately with:

```sh
mise exec -- pnpm exec vp run @remote-opencode/brain#dev
```

`vp dev` and `vp test` are built-ins. `vp run <task>` executes package scripts
or configured tasks; `vp run -r build` builds all workspaces. Without a global
CLI, invoke these through `pnpm exec` or the root scripts.

### Local authentication probe

The Worker's `/api/healthz` verifies production Access JWTs, or signed local
JWTs on loopback with `GATEWAY_MODE=local`. It returns 503 without configuration
and 401 for an invalid token. Tests/dev use a deliberately public test key; there is no
auth-disabled mode. Make a signed local request with:

```sh
TOKEN=$(mise exec -- node tooling/test/token.ts)
curl -H "Cf-Access-Jwt-Assertion: $TOKEN" http://localhost:8787/api/healthz
```

Never trust the test issuer/key in production. The gateway now exposes a
hand-written, Project-scoped relay; see [Worker routing](worker/README.md) and
[production provisioning](infra/README.md). OAuth/Preview/recovery methods remain
denied until their feature tickets implement them. The Brain's
loopback `/healthz` is only liveness, not an OpenCode server.

## Verification and CI

GitHub Actions installs Node/pnpm through mise, installs from `pnpm-lock.yaml`
and runs `pnpm run verify`: workerd handlers, JWT rejection
cases, Brain handlers, the built Brain over Node HTTP, emitted contract
consumption, authenticated embedded OpenCode on Node and a deliberate
OpenCode/client mismatch. Production-only Alchemy plan/deploy commands are
configured, but no live deployment has been performed for ticket 33 yet.

See [compatibility results](docs/toolchain-26.md) for exact versions and probes.

The fs agent has its own [Changesets/Alchemy release workflow](docs/fs-agent-releases.md):
reviewed semver release PRs, exact Brain pins and npm OIDC publishing. It is separate
from Cloudflare deployment and the Brain release pipeline. The
[product update proposal](docs/product-updates.md) records coordinated release
delivery and safe PWA activation; the release contract and implementation remain open.

Frontend/Svelte conventions and the anti-slop checks are documented in
[frontend quality](docs/agents/frontend-quality.md). All generic and Effect
rules are errors; `@oxlint/plugins` is pinned to Vite+'s bundled Oxlint version.
Svelte formatting is explicitly enabled, and PWA compiler warnings fail its
typecheck.
