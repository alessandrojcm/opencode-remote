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

A revision is activated only if the plugin bundles, the facet boots, and OpenCode's own plugin inventory reports the plugin `active` (see below). Otherwise the supervisor restores the previous revision.

## Hot-swap hardening

Answers [Facet Brain hot-swap hardening](.scratch/durable-runners/issues/34-facet-brain-hot-swap-hardening.md). It uses a lean entry with no Container: `src/swap-worker.ts` + `wrangler.swap.jsonc`.

- The facet's `globalOutbound` is the supervisor's `FakeModel` entrypoint, an OpenAI-compatible stream configured as provider `fake/slow` (`@opencode/ai/providers/openai-compatible`). Nothing in the facet reaches the Internet.
- `/activation` waits on OpenCode's `plugin.updated` event and then reads `plugin.list()`. It doesn't poll a global; a 30 s cap only catches a `setup()` that never returns.
- `POST /plugin {source, mode: cold|bluegreen, bundler: local|do}`. `bundler: "do"` bundles in the separate `PluginBundler` DO.
- `/warm[?tiny=1]` compiles the current code under a fresh Loader ID without starting a facet. `/reload` swaps to a fresh Loader ID without bundling.
- `/events` passes the facet's SSE straight through. `/events/held` is supervisor-owned and re-subscribes after each restart, with `epoch-ended`/`subscribed` markers.
- `/inflight` aborts the facet under a running RPC.

```sh
mise exec -- pnpm swap:dev --port 8791
sh scripts/swap-latency.sh http://localhost:8791          # warm/abort/cold/bluegreen series
sh scripts/swap-series.sh  http://localhost:8791 'x: 1' do cold 8
sh scripts/turn-swap.sh    http://localhost:8791 plugin   # none|plugin|abort
sh scripts/sse-swap.sh     http://localhost:8791 events/held
curl -X POST 'http://localhost:8791/spike/facet/inflight?ms=3000&abortAfter=500&gate=1'
```

Deploy with `pnpm swap:deploy --secrets-file <json with SPIKE_TOKEN>`, pass `-H "authorization: Bearer …"` (the scripts take it as an argument), then `wrangler delete -c wrangler.swap.jsonc`. Workers clocks only advance on I/O, so the facet's internal timings read near zero when deployed. Use the supervisor's wall times around RPCs.

## Effect plugins

Answers [Effect plugins in the Facet Brain](.scratch/durable-runners/issues/37-effect-plugins-in-facet-brain.md).

- The facet boots through `@opencode/sdk/workerd/effect`, whose `plugin()` registers `{ id, effect }` plugins as they are. Promise `{ id, setup }` plugins go through `fromPromise` (`@opencode/plugin/promise/adapter`), which matches vanilla's module loader.
- `pnpm build:facet` first runs `scripts/gen-runtime-modules.mjs`. It writes `src/generated/runtime-modules.ts`, which imports every shared specifier into the facet bundle and publishes it on `globalThis.__opencodeRuntimeModules`, and `src/generated/runtime-shims.json`, which holds one re-export shim per specifier. `RUNTIME_MODULES=core` (the default) shares `effect`, its top-level modules and `@opencode/plugin{,/effect}`. `vanilla` shares Bun's full set (407 specifiers, +7.2 MB). `none` shares nothing.
- The bundler marks `effect` and `@opencode/plugin` external. The supervisor adds a shim for each specifier the plugin imports to the Worker Loader module set, using the bare specifier as the module name (`"effect": { js: shim }`). It rejects a shared import that has no shim, as vanilla does.
- `POST /plugin` also accepts `shared: false` (bundle a private `effect`, optionally `effectVersion`) and `graceful: true` (close OpenCode before the abort, which runs plugin finalizers). `POST /shutdown-abort` does a graceful same-code restart. `POST /interrupt?id=` interrupts a Session. `GET /plugin-events` lists the lifecycle reports sent by `plugins/effect-probe.js`. `POST /model/script` accepts `tool`/`toolArgs`, so the fake model calls a tool first.

```sh
jq -Rs '{source: ., bundler: "do", graceful: true}' plugins/effect-probe.js | curl -X POST localhost:8791/spike/facet/plugin -H 'content-type: application/json' --data @-
curl localhost:8791/spike/facet/plugin-events
```

## Project plugins

Answers [Project plugins in a one-OpenCode-per-User Facet Brain](.scratch/durable-runners/issues/38-project-plugins-in-facet-brain.md).

- The facet boots OpenCode with the SDK's `instances` option. `key(session)` is the Session's directory (`/projects/<owner>/<repo>`), or `metadata.projectPluginKey` when a Session is pinned to its own checkout's plugin revision. `configure(key)` imports that key's plugin from the Loader set and returns it as the instance's only plugin.
- The supervisor adds `project-plugins.js` to the Loader set: a manifest from key to a lazy `import()`. `layout: "modules"` ships one content-addressed module per Project (`projects/<slug>.js`), rebuilding only Projects whose source changed. `layout: "combined"` ships one `projects.js` bundle for every Project and rebuilds all of them on any change.
- The facet wraps every Project plugin. It records `active`/`failed` (with the error) for `GET /projects`, because the Location-scoped `plugin.list` never shows instance plugins. A failed setup is caught, so the Project's Sessions still run, as in vanilla. Without the wrapper, the SDK makes the instance fail and every prompt in that Project errors. A `setup()` still pending after 10 s is marked failed. It runs detached, because a Promise setup is an uninterruptible acquire and a timeout can't interrupt it.
- `FakeModel` logs the tool names in each model request (`GET /model/log`), which shows which plugins applied to which Session.

```sh
# Projects (template plugin: tool `project_<slug>_tool`, lodash-es; flags throws|hangs|removeWebfetch)
curl -X POST localhost:8791/spike/facet/projects -H 'content-type: application/json' \
  -d '{"replace":true,"layout":"modules","parallel":true,"template":{"dirs":["/projects/acme/alpha"],"rev":"r1","removeWebfetch":true}}'
curl -X POST localhost:8791/spike/facet/turn -H 'content-type: application/json' -d '{"text":"hi","directory":"/projects/acme/alpha"}'
curl localhost:8791/spike/facet/model/log            # tools offered per Session
curl localhost:8791/spike/facet/projects             # manifest, configured instances, plugin status
curl 'localhost:8791/spike/facet/plugins?directory=/projects/acme/alpha'   # Location-scoped inventory
sh scripts/project-series.sh     http://localhost:8791 modules "1 4 16" 'x-noop: 1' 1
sh scripts/project-turn-swap.sh  http://localhost:8791 /projects/acme/beta /projects/acme/alpha
```

`POST /projects` also takes `set: {dir: source|null}` for explicit sources and `graceful: false`. `POST /turn` takes `directory` and `metadata`.

## Memory headroom

Answers [Facet Brain memory headroom](.scratch/durable-runners/issues/40-facet-brain-memory-headroom.md).

- `pnpm build:facet` now ends in `scripts/facet-form.mjs`. `FACET_FORM=raw` (default) keeps Wrangler's output, whose 212 non-Latin-1 characters make V8 store the whole text as a two-byte string (2× its size). `ascii` re-emits it with esbuild's `charset: "ascii"` and escapes the regex literals esbuild skips. `min` also minifies, keeping names. `FACET_SOURCE=embedded` (default) imports the text into the supervisor's module graph; `asset` serves it from Static Assets (`ASSETS`, `run_worker_first`) and fetches it only on a Loader miss. Assets cap a file at 25 MiB, so vanilla's raw set only works embedded. The facet hash is computed at build time.
- `POST /ballast?target=facet|supervisor|bundler&mb=&holdMs=&kind=heap|buffer` retains more JS heap (or ArrayBuffers) in that isolate. `POST /ballast/release`, `GET /memory` (isolate ids: equal ids share an isolate). `POST /load {sessions, directories}` creates Sessions with one short turn each inside the facet.
- `scripts/memory-probe.py <base> --token T <memory|headroom|series|load|reset-turn>` drives them. `headroom` steps ballast until the isolate is replaced and prints the last amount held. `series` swaps plugins and counts memory resets. `reset-turn` forces a reset while a turn runs and both SSE routes are open.

```sh
FACET_FORM=min FACET_SOURCE=asset mise exec -- pnpm swap:deploy --secrets-file <json>
python3 scripts/memory-probe.py "$B" --token "$T" headroom --target facet --step 2 --repeat 2 --quiet
python3 scripts/memory-probe.py "$B" --token "$T" series --bundler local --runs 15 --probe-every 5 --quiet
python3 scripts/memory-probe.py "$B" --token "$T" load --sessions 8 --dirs 8
python3 scripts/memory-probe.py "$B" --token "$T" reset-turn --target facet --step 160 --kind buffer --chunks 80
```

workers.dev rejects urllib's default User-Agent (error 1010), so the script sends a curl one.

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
