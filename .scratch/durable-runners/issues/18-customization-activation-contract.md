# Customization activation contract

Type: grilling
Status: open
Blocked by: 14
Map: [../map.md](../map.md)

## Question

What is the contract for agent-authored code becoming live in the Brain? Source schema, validation/build step, capability allowlist, health check on activation, revision pinning by content hash, failure isolation (so a bad plugin can't brick the Brain or other Users), approval by the User, and rollback.

## Comments

- From [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md): the contract has two artifacts, an agent-authored remote-plugin manifest (capabilities + declarative registrations) and a compiler-produced content-hash module set. Cover the npm package/version policy, size limits, `globalOutbound: null` by default, scoped capability stubs, health check, timeouts, and rollback to the last known-good hash.
- From [Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md): Project plugins are declarations in the repo, activated through the same Worker Loader bridge with revisioned activation and rollback. They're never imported directly into the Brain.
- From [Durable Object topology and ownership](09-durable-object-topology.md): Worker Loader IDs are always `<userId>:<hash of code + config>`, so isolates and their env bindings are never shared across Users. Whether the contract targets native plugins (the Brain as a Dynamic Worker) or the bridge's narrowed contract depends on the reframed [Self-written plugin hot-load spike](26-self-written-plugin-spike.md).
- From [PWA feature scope and UI approach](15-pwa-feature-scope.md): the PWA shows a read-only list of active global and Project Customizations with source and load status/errors (no editor), so the activation contract must expose per-Customization load status and the last error.
- From [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md): the PWA's read-only Customization list reads the allowlisted `skill/agent/command/plugin/mcp.list` routes. Load status and errors that OpenCode doesn't report go in a product route under `/api/app/*` in the Brain DO class.
- From [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md): the health check is OpenCode's own plugin inventory (`plugin.updated`, then `plugin.list()` showing `active`/`failed` with the error), plus a setup deadline, because a `setup()` that never returns stalls activation and every prompt. Rollback is a restart on the previous Loader ID (0.4–1.6 s). A swap during a running turn resumes it on the new revision via OpenCode's restart sweep, but discards and re-bills the in-progress model step. Decide whether swaps wait for the Session to go idle or the step to finish. In-flight Brain RPCs reject on abort, so the supervisor gates and retries. Client SSE can be held by the supervisor across the swap, with an epoch marker telling the PWA to re-fetch.
- From [Effect plugins in the Facet Brain](37-effect-plugins-in-facet-brain.md): a graceful swap interrupts a running plugin tool. OpenCode records it as "Tool execution interrupted" and the resumed turn re-asks the model, as after an abort. Finalizers run on graceful swaps only, never on eviction.
- From [Project plugins in a one-OpenCode-per-User Facet Brain](38-project-plugins-in-facet-brain.md): the swap's activation check can't confirm Project plugins, because a Project's instance is built on its Session's first call. The Location-scoped `plugin.list` never shows them either, so the PWA's Customization list needs their status from a product route. The Brain wraps each Project plugin and records `active` or `failed` (with the error) per Project and revision. As shipped, the SDK fails the whole instance on a setup error, so every prompt in that Project errors. Decide whether to fail open as vanilla does (catch the failure and run without the plugin). Enforce a setup deadline by running setup detached, since a Promise `setup()` is an uninterruptible acquire. A change to one Project's plugin restarts every Session in the Brain, so decide when Project edits apply, and whether they batch with global edits.
