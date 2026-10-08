# Self-written plugin hot-load spike

> **THROWAWAY SPIKE.** This branch answers the Worker Loader portion of
> [Self-written plugin hot-load spike](.scratch/durable-runners/issues/26-self-written-plugin-spike.md).
> It is not production code and must not be merged to `main`.

## What it proves

The Brain stores its current TypeScript plugin source in Durable Object storage.
When the test invokes the plugin, it uses `@cloudflare/worker-bundler` to fetch
and bundle the plugin's `lodash-es` dependency, then starts a Worker Loader
Dynamic Worker keyed by `spike-user:<SHA-256(source + config)>`. That Dynamic
Worker calls the Brain back to record its result.

The Brain also bootstraps OpenCode's workerd profile and uses its runtime SDK
registration seam to install the bundled `worker_loader_plugin` tool. That tool
uses the same Dynamic Worker invocation as the endpoint. A model-backed session
is still needed to make OpenCode choose that tool; `/spike/run` is the
deterministic equivalent that isolates the dynamic-code path.

`POST /spike/dynamic-brain` tests model A honestly: it tries to bind the
Brain's `DurableObjectStorage` into a Dynamic Worker and boot
`@opencode/sdk/workerd`. A failure is the important outcome—the storage API has
synchronous methods and cannot be supplied by an RPC stub. A Dynamic DO Facet
would give the Dynamic Worker a different SQLite database, so it does not meet
the "thin DO owns Brain storage" requirement.

`POST /spike/sandbox` adds model C: a separate `PluginSandbox` DO starts a Bun
Container, persists plugin source in its own DO storage, performs a native
`bun install`, and runs the TypeScript source. It is intentionally a separate
DO from the Brain, making the bridge latency visible in `elapsedMs`. It enables
Internet only to fetch `lodash-es`; do not copy that egress policy to product
code. `POST /spike/sandbox/destroy` destroys the Container while retaining the
source to exercise cold restore.

## Primary model: the Brain as a Dynamic DO Facet

`BrainSupervisor` (`src/brain-supervisor.ts`) keeps plugin revisions in its own SQLite. It runs the Brain (`src/brain-facet.ts`) as the `brain` facet: OpenCode, prebuilt by `pnpm build:facet`, plus the agent's plugin, bundled at runtime as `plugin.js`. Both run in one isolate on the facet's native SQLite.

```sh
curl http://localhost:8787/spike/facet/probe                 # boot + native plugin setup report
curl -X POST http://localhost:8787/spike/facet/state -H 'content-type: application/json' --data '{"label":"x"}'
curl http://localhost:8787/spike/facet/state                 # OpenCode sessions + facet KV
curl -X POST http://localhost:8787/spike/facet/plugin -H 'content-type: application/json' --data "$(jq -Rs '{source: .}' plugin.js)"
curl -X POST http://localhost:8787/spike/facet/abort         # same code, fresh isolate
curl http://localhost:8787/spike/facet/revision
```

A revision is activated only if the plugin bundles, the facet boots, and the plugin's `setup()` completes within 10 s. Otherwise the supervisor restores the previous revision.

## Run locally

Worker Loader is experimental and only runs inside workerd. It does not run in
Node test runners.

Model C's configured Container image is built by Docker even for
`wrangler deploy --dry-run`. Start Docker Desktop or Colima first (for example,
`colima start`).

```sh
mise exec -- pnpm typecheck
mise exec -- pnpm build
mise exec -- pnpm dev
```

In another terminal:

```sh
curl http://localhost:8787/health
curl http://localhost:8787/spike/status
curl -X POST http://localhost:8787/spike/run \
  -H 'content-type: application/json' \
  --data '{"phrase":"Plugin hot load"}'
curl -X POST http://localhost:8787/spike/forget-cache
curl -X POST http://localhost:8787/spike/run \
  -H 'content-type: application/json' \
  --data '{"phrase":"cold wake rebuild"}'
curl -X POST http://localhost:8787/spike/dynamic-brain
curl -X POST http://localhost:8787/spike/sandbox \
  -H 'content-type: application/json' \
  --data '{"phrase":"Sandbox native plugin"}'
curl -X POST http://localhost:8787/spike/sandbox/destroy
```

`/spike/status` reports the durable source revision, the last bundle/activation
measurement, and the callback received from the Dynamic Worker. Stop and start
`pnpm dev` between the two `run` calls to test durable source reload after a
real local DO reinitialisation.

## Revision safety checks

Activate a candidate only after it bundles and its `Plugin.execute()` health
check succeeds. A failed candidate leaves the previous revision active:

```sh
curl -X POST http://localhost:8787/spike/revision \
  -H 'content-type: application/json' \
  --data '{"source":"export class Plugin {"}'
curl -X POST http://localhost:8787/spike/rollback
```

## Deploy safety

Worker Loader may require Workers Paid access and/or beta access. Deploy only
to an account permitted to use it. Before a deploy, configure a `SPIKE_TOKEN`
secret; the stateless edge Worker rejects every Dynamic Worker endpoint without
its bearer token. The Brain is private behind its Durable Object binding and
does not re-check it: a long-lived DO can retain a prior `Env` value across a
secret deployment. The endpoint is intentionally local-open when the secret is
absent so Wrangler local development stays simple.

```sh
mise exec -- pnpm exec wrangler secret put SPIKE_TOKEN
mise exec -- pnpm exec wrangler deploy
```

Then include `-H "authorization: Bearer $SPIKE_TOKEN"` on every `/spike/*`
request. Do not deploy without the secret: source revision endpoints execute
user-supplied code.

When updating a deployed version that changes either Durable Object class, use
`--durable-objects-code-update-mode immediate` for this spike. Otherwise a
live DO can continue serving the old method implementation during a revision
test. Secret updates affect only the edge; wait for propagation before testing.
