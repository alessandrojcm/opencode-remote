# Project plugins in a one-OpenCode-per-User Facet Brain

Type: prototype
Status: resolved
Blocked by: 26, 27
Map: [../map.md](../map.md)
Prototype: branch `spike/self-written-plugin` (commit `6b3e74a`; `src/brain-facet.ts` `instances`, `projectModules`/`activateProjects` in `src/brain-supervisor.ts`, `scripts/project-*.sh`, "Project plugins" in `SPIKE.md`)

## Question

How do Project plugins (from the Project's repo, per [Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md)) load in a Facet Brain that runs one OpenCode instance for all of a User's Projects ([Durable Object topology and ownership](09-durable-object-topology.md))? Register them through the SDK's per-instance `instances.configure` and check that they apply only to their Project's Sessions. Measure combined bundle size and rebuild/swap cost as Projects add plugins: one bundle for all Projects, or one module per Project in the same Worker Loader set? And does a change to one Project's plugin restart every Session in the Brain? Extend `spike/self-written-plugin`.

Split out of [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) (its former item 6).

## Answer

**Project plugins load through the SDK's `instances` option and apply only to their Project's Sessions. Ship one content-addressed module per Project plugin revision, imported lazily. Any Project plugin change restarts the whole Brain, so every Project's running turn re-runs its current model step.** That restart is the cost of one isolate per User, and no module layout avoids it.

Measured locally, then deployed on Workers Paid (worker `opencode-facet-swap-spike`, deleted afterwards).

### How it works

- **Key.** The facet passes `instances: { key, configure }` to `@opencode/sdk/workerd/effect`. `key(session)` returns the Session's directory, `/projects/<owner>/<repo>`. A Session can name its own revision in `metadata.projectPluginKey` instead. `configure(key)` receives only that string. It imports the key's plugin and returns `{ plugins: [plugin] }`. The SDK caches one instance per key and Location.
- **Loader set.** The supervisor adds `project-plugins.js`, a manifest that maps each key to a lazy `import()` of that Project's module. Workerd's `ConfigPluginSource` stays `empty`, so nothing loads twice.
- **Lazy instances.** A Project instance is built on its Session's first call. The first call, which creates the Session, imports the plugin and runs `setup()`, took 44–190 ms of wall time deployed. Projects without plugins get an empty instance.

### Results

| Check | Result |
|---|---|
| Project A's plugin adds a tool and removes built-in `webfetch`; Project B's adds its own tool | A's Sessions get A's tool and no `webfetch`. B's get B's tool and keep `webfetch`. Read from the tools in each model request |
| Global (SDK-registered) plugin | applies in every Project instance and at the default Location |
| Session in a Project with no plugin, or outside `/projects` | global plugin only |
| `/projects/<owner>/<repo>` doesn't exist in the isolate | no problem: Sessions and Location boot work |
| Same plugin `id` in every Project | fine, because each lives in its own instance |
| Two Sessions in one Project pinned to different revisions (`metadata.projectPluginKey`) | each runs its own revision in the same OpenCode |
| Location-scoped `plugin.list({location})` | **never shows Project plugins**, only global and built-in ones. Instance plugins live in a separate graph |
| Project plugin `setup()` throws, as the SDK ships | the instance fails, and every prompt in that Project errors (`ClientError`, empty message) on every call. Other Projects are fine. The supervisor's activation check still passes |
| Same, with the facet's wrapper | the plugin is recorded as `failed` with its error, and the Project's Sessions run without it, as in vanilla |
| `setup()` never returns | without a deadline, prompts in that Project hang (>40 s, other Projects fine). A Promise `setup()` is an uninterruptible `acquireRelease`, so a plain timeout can't stop it. Running it detached with a 10 s deadline marks it failed, and the Session proceeds at 10.0 s |
| Changing Project A's plugin while a turn runs in Project B | B's turn is interrupted (graceful close keeps the partial text as an aborted step), resumed after the restart, and re-asked from the model. Same as any plugin swap |

### Cost as Projects add plugins (deployed)

Each Project plugin imports `lodash-es`. `@cloudflare/worker-bundler` emits about 274 KB for it; `snakeCase` and `kebabCase` plugins came out the same size, so it isn't tree-shaken. "One" means changing a single Project.

| Projects | `combined`: Project KB / bundle, all or one / downtime | `modules` (parallel bundler DOs): Project KB / bundle all / bundle one / downtime |
|---|---|---|
| 1 | 274 / 3.1, 2.7 s / 1.5–1.7 s | 274 / 3.4 / 2.5 s / 1.6–1.7 s |
| 4 | 277 / 3.1, 3.3 s / 1.5–1.8 s | 1,095 / 6.1 / 2.5 s / 1.5–1.6 s |
| 16 | 289 / 3.1, 3.1 s / 1.6–2.3 s | 4,380 / 7.2 / 2.4 s / 1.6–1.8 s |
| 32 | — | 8,760 (30.5 MB module set) / 9.8 / 2.4–4.1 s / 1.8–2.1 s |

- **Downtime barely moves.** It stays the 22 MB OpenCode compile from [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) (abort to constructor 1.2–2.1 s). Even +8.8 MB of Project modules adds only about 0.3 s. There were no stalls or memory resets in about 30 deployed swaps, including 5 at 30.5 MB.
- **`combined`** bundles shared dependencies once. But every change rebuilds every Project, and one Project's broken build blocks updates for all of them.
- **`modules`** rebuilds only the changed Project, in about 2.5 s whatever the count. Each module carries its own copy of its dependencies, so 274 KB per Project here. The module cap (~64 MiB) allows roughly 150 Projects of this size, fewer if Sessions pin extra revisions.
- **Recommendation: `modules`, content-addressed by bundle hash.** Sessions on the same revision share a module, and pinned revisions fit naturally. If duplicated dependencies ever matter, hoist common packages into shared modules, as the `effect` shims do.

### Consequences

- **Any Project plugin change restarts every Session in the Brain.** New code means a new Loader ID, which means a new isolate. Avoiding that would take a facet per Project, which would split the one-OpenCode-per-User topology. So the remaining lever is policy, for [Customization activation contract](18-customization-activation-contract.md): batch Project and global edits, and decide when to apply them.
- **The Brain must check and report Project plugin health itself.** The supervisor's activation check only covers the default Location, because Project instances are built lazily. The Location-scoped `plugin.list` can't see Project plugins either. So the Brain keeps per-(Project, revision) status from the wrapper and serves it from a product route. Fail open, as vanilla does: catch setup failures, and enforce a detached setup deadline.
- **Key by (Project, revision).** Every Session has its own Devbox checkout, so its Project plugins can differ from those of other Sessions in the same Project. A pinned Session names its revision in metadata. Updating that pin still needs a Brain restart, because the revision's module has to join the Loader set.
- **Two graphs per Project.** Each Project with Sessions runs an instance graph next to the shared Location graph, which still serves Location-scoped API calls. Memory wasn't measured; see [Facet Brain memory headroom](40-facet-brain-memory-headroom.md).
- **Alternative, not tested.** A workerd `ConfigPluginSource` and module loader backed by the Loader set would load Project plugins into the shared Location graph, as vanilla does. That would make `plugin.list` show them and drop the second graph. It needs internal overrides or an upstream seam, unlike the public `instances` option.

## Comments
