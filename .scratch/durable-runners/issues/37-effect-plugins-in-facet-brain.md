# Effect plugins in the Facet Brain

Type: prototype
Status: resolved
Blocked by: 26
Map: [../map.md](../map.md)
Prototype: branch `spike/self-written-plugin` (commit `622684e`; `scripts/gen-runtime-modules.mjs`, `plugins/effect-probe.js`, "Effect plugins" in `SPIKE.md`)

## Question

Can an agent-written `@opencode/plugin/effect` plugin run in the Facet Brain from [Self-written plugin hot-load spike](26-self-written-plugin-spike.md) and share OpenCode's own `effect` instance? Ship `effect` and `@opencode/plugin` as shared modules of the prebuilt bundle, and have `@cloudflare/worker-bundler` mark them external in the plugin bundle. Prove that a plugin using scopes, finalizers and cancellation works, including across a revision swap: do the old revision's finalizers run when the facet is aborted? Extend `spike/self-written-plugin`.

Split out of [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) (its former item 5).

## Answer

**Yes. An agent-written `@opencode/plugin/effect` plugin runs in the Facet Brain on OpenCode's own `effect` instance, with working scopes, finalizers and cancellation.** On a revision swap, the old revision's finalizers run only if the supervisor closes OpenCode before the abort. A bare `facets.abort()` skips them. A graceful close adds about 60 ms and keeps turn resumption, so it should be the default swap.

Measured locally and then deployed on Workers Paid (worker `opencode-facet-swap-spike`, deleted afterwards).

### How the sharing works

The approach copies vanilla. On Bun, OpenCode's `Bun.plugin` runtime modules hand every plugin the host's `effect` and `@opencode/plugin`, and refuse a plugin's private copy.

1. **Host side.** At build time a generated module imports every shared specifier into the prebuilt facet bundle and publishes the namespaces on `globalThis.__opencodeRuntimeModules`.
2. **Plugin side.** `@cloudflare/worker-bundler` marks `effect` and `@opencode/plugin` external (`externals` covers subpaths). The supervisor reads the bare specifiers left in the bundle and adds one generated shim per specifier to the Worker Loader module set. The shim is named by the bare specifier (`"effect": { js: shim }`) and re-exports that specifier's names from the global registry. Worker Loader resolves `import { Effect } from "effect"` in `plugin.js` to that module. A shared import with no shim is rejected at bundle time, as vanilla rejects it.
3. **Registration.** The facet now boots through `@opencode/sdk/workerd/effect`, whose `plugin()` takes `{ id, effect }` plugins as they are. Promise `{ id, setup }` plugins are wrapped with `fromPromise`, which matches vanilla's module loader. The Promise SDK can't register an Effect plugin. The Effect client returns Schema class instances, so facet RPC results must be turned into plain objects before DO RPC can clone them.

The probe plugin got `Scope.Scope` from the host context, used `acquireRelease`, `addFinalizer` and a `forkScoped` ticker, and added a tool whose input is a plugin-built `Schema.Struct` and whose `execute` is an Effect. It found `Effect`/`Schema` identical to the host's. The plugin bundle is **2.5 KB and bundles in 0.1–0.15 s** in the bundler DO, with no npm install. The [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) lodash plugin took 2.5–4 s.

### Results

| Check | Result |
|---|---|
| Effect plugin activates, `plugin.list()` reports it `active` | yes |
| Plugin `Schema` tool input decoded by OpenCode; tool runs through a real model turn | yes (`completed`) |
| Cancellation: `session.interrupt` during the plugin tool | the tool fiber is interrupted (`onInterrupt` runs) and OpenCode records "Tool execution interrupted" |
| Ungraceful swap or `abort` (old revision's finalizers) | **none run**: no `release`, no finalizer, no `onInterrupt` on the ticker. The old fibers don't keep running either (no zombie ticks) |
| Graceful swap (close the SDK scope, then abort) | ticker interrupted, `addFinalizer` and `acquireRelease` release both run with `Exit.Success`; shutdown 51–73 ms deployed |
| Turn running during a graceful swap | resumes on the new facet as after an abort: OpenCode keeps the execution claim on graceful shutdown on purpose, and a running plugin tool is interrupted (`onInterrupt` runs) and recorded as interrupted before the model is re-asked |
| Swap downtime, deployed, `core` module set | graceful 1.37–1.40 s, ungraceful 1.35–1.91 s, same-code graceful restart 0.16–0.18 s; `/reload` 1.2–1.9 s (unchanged from the hot-swap hardening ticket) |

### Private copies and module-set size

- **A private `effect` copy only works if it is the identical version.** Private `4.0.0-rc.112` (the host's own version) ran, but the bundle was 714 KB and took 3 s. Private `4.0.2`, the current stable that an agent would likely pin, failed activation inside OpenCode (`TypeError: Cannot read properties of undefined (reading 'stackFrame')` in `Plugin.load`). Private `3.22.2` hung `setup()` until the 30 s deadline. Both were rolled back cleanly. So the bundler must always externalise `effect` and `@opencode/plugin`, and the agent can't choose its own `effect` version.
- **Share the core set, not vanilla's full set.** Vanilla's discovery shares 407 specifiers, including all of `effect/unstable/*`, and grows the facet bundle from 21.8 MB to 28.9 MB. With that build deployed, calls into the facet stalled for about 28–30 s at random: graceful shutdowns, new-facet construction and a plain read all hit it, with or without the plugin's background fiber, and even with a Promise plugin. Local runs never stalled. The `core` set (`effect`, its top-level modules, `@opencode/plugin{,/effect}`: 140 specifiers, +0.45 MB) never stalled in about 30 deployed operations. The cause is unconfirmed and was handed to [Facet Brain memory headroom](40-facet-brain-memory-headroom.md). A plugin that imports an unshared module (for example `effect/unstable/http`) is rejected at bundle time. The shared list can grow one specifier at a time.

### Consequences

- **Swap protocol:** gate, bundle, **graceful close of the old facet's OpenCode**, abort, activate, roll back. That changes step 2 of the [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) protocol. Eviction, memory resets and deploys stay ungraceful, so a plugin can't rely on its finalizers, just as with a killed Bun process. Durable cleanup belongs in the next activation.
- The Effect SDK boot means the Brain's own code talks to OpenCode through the Effect client.

## Comments

