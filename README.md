# Remote OpenCode

An embedded OpenCode V2 Brain on a Sprite, a Sandbox Sprite per Project, and a Cloudflare
Control plane in front. There is no product UI: the User works through the stock OpenCode
apps, reaching the Brain through Cloudflare One, Access and a relay Worker
([ADR 0005](docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)). See the
[spec](.scratch/remote-opencode/spec.md) and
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
| [`worker/`](worker/README.md)       | Control plane gateway in workerd                                        |
| [`brain/`](brain/README.md)         | Loopback Node server; future embedded OpenCode/runtime                  |
| [`fs-agent/`](fs-agent/README.md)   | Public, self-contained Sandbox filesystem agent and shared RPC contract |
| [`contracts/`](contracts/README.md) | Runtime-neutral Effect schemas; emitted ESM and declarations            |
| [`sprites/`](sprites/README.md)     | Shared Sprites Effect service and Node/workerd transport verification   |
| `tooling/`                          | Dependency alignment checks, smoke tests and JWT fixtures               |
| `infra/`                            | Reserved for the Cloudflare Alchemy stack in ticket 33                  |

Contracts, Sprites and the fs agent build before consumers. Build before tests/typechecks on a fresh
install:

```sh
mise exec -- pnpm run build
mise exec -- pnpm run typecheck
mise exec -- pnpm run test
mise exec -- pnpm run check
```

`check` combines Vite+ formatting, linting and type-aware checks. `typecheck`
also regenerates Worker runtime/binding types.
Separate `lint`, `format`, `format:check` and `check:versions` scripts are
available. Historical research and existing agent configuration are outside
the product formatter's scope.

## Development

### Brain and Sandbox deployment

One persistent Brain and one Sandbox run this repository's product. CI deploys the
Brain runtime on every verified merge to `main`. `deploy:apply` runs verification
before provisioning or reprovisioning the persistent Sprites; `deploy:verify` checks
the authenticated routed runtime. See [deployment setup, SSH access and recovery](tooling/deploy/README.md)
for credentials, ownership state, costs and remaining acceptance limits. These
commands do not change the production Cloudflare gateway.

### Local Worker

Run the gateway Worker locally (the Brain runs separately, for example the deployed Brain):

```sh
cp worker/.dev.vars.example worker/.dev.vars
mise exec -- pnpm exec vp -C worker dev --port 8787
```

Run a local Brain with:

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
delivery; the release contract and implementation remain open.

All generic and Effect anti-slop rules are errors; `@oxlint/plugins` is pinned to Vite+'s
bundled Oxlint version. The vendored plugin's provenance is in
[`tooling/oxlint/anti-slop/UPSTREAM.md`](tooling/oxlint/anti-slop/UPSTREAM.md).
