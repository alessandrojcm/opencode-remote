# Brain-to-Devbox walking skeleton

Type: prototype
Status: resolved
Blocked by: 01, 02, 16, 17, 23
Map: [../map.md](../map.md)

## Question

Does the riskiest path work end to end? Spike: OpenCode V2 booted in a DO via `@opencode/sdk/workerd`, one Session, a Namespace Devbox created for it, and the agent's bash/read/edit tools executing on that Devbox. Measure latency per tool call and confirm the Session resumes after DO eviction. Spike code on `spike/brain-to-devbox`.

## Answer

**Verdict: the two ends work, but the Brain-to-Devbox path does not yet work end to end.** The throwaway spike is on `spike/brain-to-devbox` at [`src/worker.ts`](../../../src/worker.ts) and [`scripts/probe-namespace.ts`](../../../scripts/probe-namespace.ts).

- A local Wrangler Durable Object booted `@opencode/sdk/workerd` successfully. `GET /health` through the Worker reached the Brain and returned `{"brain":"ready"}` from the initialized OpenCode workerd profile.
- With the local browser `devbox login` credential, the maintained Namespace Node SDK created a `builtin:default` Devbox, then ran the command/write/read round trip and deleted the Devbox: create/boot **394 ms**, bash **6,161 ms**, edit **97 ms**, read **96 ms**, delete **100 ms**. No probe Devboxes were retained.
- This is not a runnable Brain-to-Devbox integration yet. Namespace SDK v1.4.0 executes commands through `@connectrpc/connect-node`'s HTTP/2 transport over the gateway WebSocket; Cloudflare's `node:http2` is a non-functional compatibility stub. OpenCode's public workerd facade also cannot inject the required remote Shell, FileSystem, FileSystemSearch, Vcs, and Snapshot services. So no OpenCode Session can yet run its tools on the Devbox, and eviction recovery cannot be meaningfully tested.
- The scoped `NSC_TOKEN` path remains a separate authorization follow-up: lifecycle calls worked through `fnox`, but the gateway rejected `devbox.exec()` with `403 access denied`. Per the User's direction, defer it rather than blocking the transport decision on it.

Next decision: [Workerd-compatible Namespace agent transport](31-workerd-compatible-namespace-agent-transport.md) determines whether Namespace can supply or accept a workerd-compatible native transport; it must not quietly replace Namespace's transport with a Brain-owned execution protocol.

## Comments

- Probe (2026-10-08): `fnox exec` supplied `NSC_TOKEN`; lifecycle create/activate/delete succeeded, but Node SDK `devbox.exec()` received `403 access denied` from the authenticated `agent` gateway. The diagnostic probe preserved Namespace request id `ov6gofd24vj6f9t4supkagbu7c` for the refusal (Devbox `oendtjhercose`, backing instance `695mmaivg4jtc`; deleted during cleanup). The token UI reportedly includes `instance/dial_host`, so confirm that the current Keychain `NSC_TOKEN` is that token's value; otherwise ask Namespace to inspect the request id for an effective-grant/owner-policy denial. Never record the token value here.
- Use the internal composition route from [Workerd remote service composition](17-workerd-remote-service-composition.md); watch upstream #42184 (workerd shell permission parser).
- From [Durable Object topology and ownership](09-durable-object-topology.md): include a stress test. With one per-User Brain and no cap on concurrent Sessions, add Sessions until something breaks, and record which limit gave out first: memory (128 MB), single-thread CPU, the 6 simultaneous outbound connections, or storage.
- From [Devbox lifecycle policy](11-devbox-lifecycle-policy.md): verify that stopping and restarting a non-ephemeral Devbox resets Namespace's plan runtime cap, and measure stop→start resume latency versus a full rebuild from the Session branch.
- From [Session-branch Git proxy](29-session-branch-git-proxy.md): the spike also covers the Git proxy. It should test clone, fetch, a Session-branch push, a rejected push (other branch, tag or delete), an expired or replaced capability, retry after the installation token is refreshed (401), a large streamed push near the plan body limit, protocol v1 vs v2, and LFS disabled.
- From [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md): the skeleton's edge is one Worker script exporting the gateway `fetch` and `class Brain`. Verify that SSE `/api/event` relayed through `stub.fetch` arrives unbuffered (first-event latency, 15 s heartbeat, cancelled on disconnect), that the allowlist returns 404 for `credential.list`, and that the Brain wakes and resumes behind the gateway.
- From [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): all six remote services (Shell, Pty excluded, FileSystem, FileSystemSearch, Vcs, Snapshot) plus stdio MCP are required. Measure the first snapshot push to an empty Artifacts repo on a real Project (and whether Artifacts `import` from GitHub can seed it); check that edit/write/patch diffs render; check that MCP can connect lazily without waking a stopped Devbox; check whether Namespace reports SSH connections.
- From [OAuth callback broker](22-oauth-callback-broker.md): connect one remote MCP server through the broker end to end (own CIMD document, DCR fallback, signed `state`, `/oauth/callback`). Evict the Brain mid-consent and mid-device-flow and check that the flow still completes from DO storage and alarm polling. Check whether an installed iOS PWA and the browser finishing consent share the gateway cookie.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): use `@namespacelabs/sdk`. Also (a) find the minimal `nsc token create --grant` set that can create/start/**stop**/delete a Devbox and CRUD Blueprints (docs list no `stop` action or Blueprint resource); (b) record what `builtin:default` ships with. Spike token: minted by the User, location: _TBD — User to fill in_.
- From [Brain-to-Devbox transport after the workerd finding](36-brain-to-devbox-transport-revisited.md): the end-to-end transport path moves to [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md). These checks are not in that ticket and wait in the map's fog: the Git proxy, SSE relay through the gateway, the OAuth broker, the Artifacts snapshot push and seeding, Vcs/Snapshot replacements, stop→start latency, the Session stress test, and Namespace stop/Blueprint grants.
