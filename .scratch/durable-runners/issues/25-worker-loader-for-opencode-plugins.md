# Agent-written plugins via Worker Loader

Type: research
Status: open
Blocked by: none
Research: branch `research/worker-loader-for-opencode-plugins`, findings at `.scratch/durable-runners/research/worker-loader-for-opencode-plugins.md` on that branch
Map: [../map.md](../map.md)

## Question

Can an OpenCode plugin the agent writes at runtime (TypeScript, with npm dependencies) become live in a Brain running on workerd, with the same "write it and it reloads" experience as OpenCode on Bun? Investigate:
1. Worker Loader / Dynamic Workers: the module formats it accepts (JS, TS?, CommonJS, JSON, Wasm), size limits, caching by ID, cold-start cost, bindings and RPC to and from the parent (can the loaded Worker call back into the Brain, and can the Brain call its exports?), isolation and network controls (`globalOutbound`), pricing, and availability (beta or GA, paid plan).
2. Turning TS plus npm deps into a module set at runtime inside workerd: TS transpilation (strip-types or a bundled `esbuild-wasm`/`sucrase`/`swc-wasm`, given `WebAssembly.compile` from buffers is banned but bundled Wasm modules are allowed), fetching and resolving npm packages over `fetch` (registry tarballs, esm.sh-style CDNs), and any Cloudflare-provided bundler for Dynamic Workers.
3. OpenCode's plugin API surface: which plugin capabilities (`tool`, `agent.transform`, `session.hook`, `permission.hook`, providers, …) are pure data or async functions that could be proxied over RPC to a plugin in another isolate, versus ones needing synchronous in-process access or Effect handles. Where in OpenCode (`packages/plugin`, `packages/core/src/plugin*`, `ConfigPluginSource`) a "remote plugin" source could plug in, and how plugin reload works today.
4. Any prior art: Cloudflare examples of user-supplied code via Worker Loader, or upstream OpenCode discussion of hosted or remote plugins.
