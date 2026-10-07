# Brain-to-Devbox walking skeleton

Type: prototype
Status: open
Blocked by: 01, 02, 16, 17, 23
Map: [../map.md](../map.md)

## Question

Does the riskiest path work end to end? Spike: OpenCode V2 booted in a DO via `@opencode/sdk/workerd`, one Session, a Namespace Devbox created for it, and the agent's bash/read/edit tools executing on that Devbox. Measure latency per tool call and confirm the Session resumes after DO eviction. Spike code on `spike/brain-to-devbox`.

## Comments

- Use the internal composition route from [Workerd remote service composition](17-workerd-remote-service-composition.md); watch upstream #42184 (workerd shell permission parser).
- From [Durable Object topology and ownership](09-durable-object-topology.md): include a stress test. With one per-User Brain and no cap on concurrent Sessions, add Sessions until something breaks, and record which limit gave out first: memory (128 MB), single-thread CPU, the 6 simultaneous outbound connections, or storage.
- From [Devbox lifecycle policy](11-devbox-lifecycle-policy.md): verify that stopping and restarting a non-ephemeral Devbox resets Namespace's plan runtime cap, and measure stop→start resume latency versus a full rebuild from the Session branch.
- From [Session-branch Git proxy](29-session-branch-git-proxy.md): the spike also covers the Git proxy. It should test clone, fetch, a Session-branch push, a rejected push (other branch, tag or delete), an expired or replaced capability, retry after the installation token is refreshed (401), a large streamed push near the plan body limit, protocol v1 vs v2, and LFS disabled.
- From [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md): the skeleton's edge is one Worker script exporting the gateway `fetch` and `class Brain`. Verify that SSE `/api/event` relayed through `stub.fetch` arrives unbuffered (first-event latency, 15 s heartbeat, cancelled on disconnect), that the allowlist returns 404 for `credential.list`, and that the Brain wakes and resumes behind the gateway.
- From [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): all six remote services (Shell, Pty excluded, FileSystem, FileSystemSearch, Vcs, Snapshot) plus stdio MCP are required. Measure the first snapshot push to an empty Artifacts repo on a real Project (and whether Artifacts `import` from GitHub can seed it); check that edit/write/patch diffs render; check that MCP can connect lazily without waking a stopped Devbox; check whether Namespace reports SSH connections.
- From [OAuth callback broker](22-oauth-callback-broker.md): connect one remote MCP server through the broker end to end (own CIMD document, DCR fallback, signed `state`, `/oauth/callback`). Evict the Brain mid-consent and mid-device-flow and check that the flow still completes from DO storage and alarm polling. Check whether an installed iOS PWA and the browser finishing consent share the gateway cookie.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): use `@namespacelabs/sdk`. Also (a) find the minimal `nsc token create --grant` set that can create/start/**stop**/delete a Devbox and CRUD Blueprints (docs list no `stop` action or Blueprint resource); (b) record what `builtin:default` ships with. Spike token: minted by the User, location: _TBD — User to fill in_.
