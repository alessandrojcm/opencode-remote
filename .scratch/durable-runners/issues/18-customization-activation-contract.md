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
