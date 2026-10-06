# Workerd remote service composition

## Answer (TL;DR)

- **Recommendation: upstream an additive remote-service composition option, then use the Effect workerd SDK.** Keep `workspaceProviders` for the Namespace Workspace driver and add a supported `replacements` (or a narrower named remote-services option) applied *after* the workerd profile. That retains the public Effect SDK, its typed in-process client, plugins, and Durable Object recovery behaviour while allowing the Brain to replace the six unavailable/no-op services. [effect/workerd.ts:10-21](#sdk-effect-workerd), [server/workerd.ts:54-88](#server-workerd), [server/routes.ts:115-149](#server-routes)
- **Today, (a) gets only the Workspace driver.** `OpenCodeWorkerd.create` from `@opencode/sdk/workerd/effect` accepts `workspaceProviders`, which replaces `WorkspaceDriver.node`; it does not expose a replacement graph. Its Promise counterpart accepts plugins and instances, but explicitly omits workspace providers. Neither public workerd facade can currently replace Shell, Pty, FileSystem, FileSystemSearch, Vcs, or Snapshot. [effect/workerd.ts:10-21](#sdk-effect-workerd), [promise.ts:20-23](#sdk-promise), [workerd.ts:9-32](#sdk-promise-workerd)
- **(b) is the best short-lived spike route, not the product boundary.** Compose `ServerWorkerd.serverOptions({ storage, ... })`, then `ServerFetch.make(options, { overrides: [...ServerWorkerd.replacements(...), custom] })`; add `WorkspaceDriver.node.replace(WorkspaceDriver.registryNode({ namespace }))` to the custom tail. It preserves `events.persist: true`, inline config, and all normal routes, but returns only a fetch router. The richer internal alternative is `EmbeddedHost.create({ workspaceProviders, ... }, { overrides })`; it also preserves the typed session/workspace/plugin handles. Both use `internal`/server/core implementation packages rather than the SDK's documented workerd surface. [server/workerd.ts:54-88](#server-workerd), [server/fetch.ts:11-53](#server-fetch), [internal/host.ts:17-66](#sdk-internal-host)
- **(c) should expose composition on both public facades, but not through the plugin API.** A workerd `CreateOptions` addition should accept SDK-owned replacement factories/layers for the explicitly remote services and merge them after the profile replacements; the Effect facade should keep `workspaceProviders`, while the Promise facade should also expose it if the Promise API remains supported for the Brain. Plugin registration happens after the service graph is built, so it cannot replace its core nodes; plugins remain appropriate for policy and agent-facing tools. [routes.ts:142-149](#server-routes), [promise.ts:33-59](#sdk-promise), [workerd.ts:75-88](#server-workerd)
- **(d) is viable only as a pinned, small emergency fork.** The fork should change the two SDK workerd option types/constructors, not duplicate OpenCode's server or alter the profile: merge caller replacements after `profile.replacements` and add Workspace driver support to Promise if needed. It then follows every upstream change to the six service interfaces, `LayerNode` composition, workerd profile, and SDK host. The August layer-graph refactor alone changed 118 files, including the workerd server and SDK host, illustrating this coupling. [commit `36ac35a7`](#local-git-history)
- The six replacements are feasible at the node level: `Shell.node`, `Pty.node`, `FileSystem.node`, `FileSystemSearch.node`, `Vcs.node`, and `Snapshot.node` are service nodes (five Location-scoped; Shell too) and the profile already replaces five of them; **Shell is not currently replaced by the profile**, but its standard implementation writes output to the Brain filesystem and therefore must be replaced for a real Devbox. [shell.ts:54-79](#core-shell), [shell.ts:441-455](#core-shell), [server/workerd.ts:75-88](#server-workerd)
- Open upstream work confirms the Workspace direction but does not yet provide this composition API: #45612 is an open, assigned request for supported WorkspaceDriver registration; #42184 is an open workerd shell-permission-parser blocker. Open PRs #52978 and #52979 improve remote Workspace filesystem reads and ripgrep executable selection respectively, but neither changes workerd service injection. [#45612](#upstream-45612), [#42184](#upstream-42184), [#52978](#upstream-52978), [#52979](#upstream-52979)

## Findings

### The profile deliberately owns the default runtime graph

`ServerWorkerd.serverOptions` pins `events.persist: true`; the comment explains that durable event history is necessary for a Session interrupted by Durable Object eviction to resume. `ServerWorkerd.replacements` supplies the DO SQLite database and replaces the local process spawner, Snapshot, Vcs, FileSystem, FileSystemSearch, Pty, and directory plugin discovery. The replacement list is applied after the normal server replacements, so its entries win. `ServerFetch.make` builds eagerly and independently starts the suspended-session recovery sweep. Any composition approach should call these functions rather than recreate their choices. [server/workerd.ts:54-88](#server-workerd), [server/fetch.ts:26-47](#server-fetch), [server/routes.ts:115-149](#server-routes)

The profile does **not** replace `Shell.node`. The normal Location-owned Shell uses a local output-file lifecycle and promises cursor-based output, even though subprocess spawning reaches the environment. That makes a Namespace execution proxy necessary in workerd, and its replacement must retain `create/list/get/wait/result/timeout/output/remove` semantics. [shell.ts:54-79](#core-shell), [shell.ts:441-455](#core-shell)

### Comparison of the four routes

| Route | Exact entry point and replacement reach | Plugins / durable events | Upgrade burden |
| --- | --- | --- | --- |
| **(a) Public Effect workerd SDK, now** | `@opencode/sdk/workerd/effect` → `OpenCodeWorkerd.create({ storage, workspaceProviders })`. It calls `WorkerdProfile.make`, passes `workspaceProviders` to `OpenCode.create`, and passes the fixed profile replacements as embed overrides. The host appends a `WorkspaceDriver.node` registry replacement. This reaches **Namespace Workspace only**, not the six services. | Uses `EmbeddedHost`; its returned interface contains plugin registration, Workspace lifecycle handles, typed Session operations, and client events. The profile's `serverOptions` preserves `events.persist`. | Lowest, public API. Incomplete for the Brain because the remote services remain unavailable/no-op/local. [effect/workerd.ts:10-27](#sdk-effect-workerd), [internal/host.ts:28-65](#sdk-internal-host) |
| **(b) Internal/direct embedding, now** | Lowest-level: `ServerFetch.make(ServerWorkerd.serverOptions(input), { overrides: [...ServerWorkerd.replacements(input), custom] })`, where `custom` ends with the Workspace registry and node replacements. Or `EmbeddedHost.create({ workspaceProviders }, { overrides })` for the SDK-shaped handles. Every listed service can be swapped with its `.node.replace(...)`; custom must follow profile replacements. | `serverOptions` still sets persisted events; `EmbeddedHost` exposes `SdkPlugins.Service` and calls session recovery. `ServerFetch` has HTTP plugin routes but does not itself return the host plugin/session handles. | Medium-to-high: `@opencode/sdk/internal/host`, `@opencode/server/*`, `@opencode/core/*`, and `@opencode/util/*` are not exported by the SDK package. It also depends on `LayerNode.Replacements`, explicitly refactored recently. [server/fetch.ts:11-53](#server-fetch), [internal/host.ts:17-66](#sdk-internal-host), [sdk-package.json:18-23](#sdk-package) |
| **(c) Add public workerd composition** | Extend `@opencode/sdk/workerd/effect` and `@opencode/sdk/workerd` `CreateOptions`; construct `[...profile.replacements, ...callerReplacements]` and pass it as overrides. Keep `workspaceProviders` in Effect and add it to Promise (or publish a single stable provider-registration contract). The additive tail can replace all six services; it can also replace Shell, which the profile leaves local. | Same public host and registration path as (a); profile options still set persisted events. Do **not** make service replacement a plugin hook: plugins register after `EmbeddedHost.create` has built the routes/runtime. | Low for the Brain after accepted, shared and versioned by OpenCode; requires upstream API design/review and upstream tests. Prefer a typed, narrowly documented remote-services option over exporting raw `LayerNode` as a permanent general extension surface. The latter recommendation is architectural judgement. [effect/workerd.ts:10-21](#sdk-effect-workerd), [promise.ts:33-59](#sdk-promise), [routes.ts:142-149](#server-routes) |
| **(d) Small fork** | Fork only the workerd SDK wrapper(s) described in (c), preserving `WorkerdProfile.make` and `EmbeddedHost.create`. It can expose providers and the custom tail immediately, so all six services are replaceable. | Preserved if the fork continues to derive options/replacements from `WorkerdProfile.make`; do not copy profile code or set `events.persist` independently. | Highest ongoing burden: carry a source/package pin plus conflicts whenever the SDK host, replacement graph, workerd profile, or service interfaces change. Use only while (c) is pending and upstream the minimal diff. [internal/workerd.ts:8-20](#sdk-internal-workerd), [commit `36ac35a7`](#local-git-history) |

### What a Namespace composition must replace

The target interfaces are Location services. `FileSystem` has `read/list/find/write`; `FileSystemSearch` has `find`; `Pty` includes list/get/create/update/remove/write/attach and attachment replay/cursor/callback semantics; `Vcs` combines an adapter with mutable provider registration; Snapshot exposes mutable configuration plus capture/files/diff/restore. Thus the upstream option enables injection, not implementation: the Brain still needs Namespace-backed implementations satisfying these interfaces. [filesystem.ts:90-100](#core-filesystem), [filesystem/search.ts:184-202](#core-filesystem-search), [pty.ts:53-91](#core-pty), [vcs.ts:38-56](#core-vcs), [snapshot.ts:43-70](#core-snapshot)

The Workspace driver is separately global. Its `create` must be idempotent across crashes/races, `connect` returns an Environment driver in a scope, and lifecycle methods receive/persist an opaque binding. For the Brain, the Namespace Devbox identifier and Devbox connection material belong in that binding; this conclusion builds on the prior remote-execution-seam research. [workspace/driver.ts:9-61](#core-workspace-driver)

### Upstream status and local history

As checked 2026-10-06, #45612 is open and assigned. It asks precisely for supported third-party WorkspaceDriver registration because `workspaceProviders` is available to an embedded Effect host but not through plugins or the Promise SDK. #42184 remains open and says workerd's shell permission scan cannot load its dynamic tree-sitter WASM parser; a remote Shell replacement does not remove that permissioning blocker. [#45612](#upstream-45612), [#42184](#upstream-42184)

Two open PRs target remote Workspace correctness: #52978 routes workspace filesystem reads/listing/canonicalization through `Environment.files`; #52979 makes workspace ripgrep invoke bare `rg` in the workspace rather than a server-local path. Both target `v2` and are not present in the inspected local `v2` checkout. They lower the later Devbox adapter burden if merged, but they do not expose service replacement composition. [#52978](#upstream-52978), [#52979](#upstream-52979)

The local checkout's relevant history includes `36ac35a7` (2026-08-31, “make layer graphs opaque and composable”), which touched `packages/server/src/workerd.ts` and `packages/sdk/src/internal/host.ts`; it and the earlier workspace/environment refactor demonstrate why a private embedding against the graph internals is upgrade-sensitive. No local commit after the checked history supplied a public workerd replacement hook. [commit `36ac35a7`](#local-git-history), [commit `ade8175a`](#local-git-history)

## Implications for the map

- Add a build prerequisite: obtain an upstream-supported workerd remote-service composition API before treating the Brain-to-Devbox slice as product-ready. The recommended proposal is public Effect workerd options for `workspaceProviders` plus a typed additive replacement tail for Namespace Shell, Pty, FileSystem, FileSystemSearch, Vcs, and Snapshot; maintain a minimal pinned fork only if that blocks the spike.
- The Brain-to-Devbox skeleton can begin with the current Effect SDK and the Namespace Workspace driver, but it must be explicitly a spike. It cannot deliver working HTTP filesystem navigation, terminal, VCS, or snapshot behaviour without route (b), (c), or (d).
- Preserve `ServerWorkerd.serverOptions` and `WorkerdProfile.make` in every route. In particular, do not accidentally drop `events.persist: true` or eager boot/recovery while composing services: those are the Brain's Durable Object eviction-recovery contract.
- Split implementation acceptance criteria by service contract: Shell execution/output/cancel; Pty replay/interactive stream; FileSystem + search; Vcs; Snapshot. A driver alone does not satisfy these APIs.
- Track upstream #45612, #42184, #52978, and #52979. #52978/#52979 may eliminate two existing remote-workspace bugs after merge; #42184 remains a workerd shell permissioning blocker even with a remote Shell service.

## Sources

### OpenCode V2 local source (branch `v2`, inspected 2026-10-06)

<a id="sdk-effect-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/effect/workerd.ts` lines 10-27.

<a id="sdk-promise-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/workerd.ts` lines 9-32.

<a id="sdk-promise"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/promise.ts` lines 20-59.

<a id="sdk-internal-host"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/internal/host.ts` lines 17-66.

<a id="sdk-internal-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/internal/workerd.ts` lines 8-20.

<a id="sdk-package"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/package.json` lines 3-37.

<a id="server-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts` lines 19-88.

<a id="server-fetch"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/fetch.ts` lines 11-53.

<a id="server-routes"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/routes.ts` lines 80-149.

<a id="core-workspace-driver"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/workspace/driver.ts` lines 9-88.

<a id="core-shell"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/shell.ts` lines 54-79 and 441-455.

<a id="core-filesystem"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/filesystem.ts` lines 90-100 and 207-211.

<a id="core-filesystem-search"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/filesystem/search.ts` lines 184-202.

<a id="core-pty"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/pty.ts` lines 53-91 and 317-321.

<a id="core-vcs"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/vcs.ts` lines 38-56 and 256-260.

<a id="core-snapshot"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/snapshot.ts` lines 43-70 and 208-224.

<a id="local-git-history"></a>Local checkout `git log`: `36ac35a7c86116733caac53e0c0134ca910e9222` (2026-08-31, “refactor(util): make layer graphs opaque and composable”); `ade8175ad84c527d3f69e9e915c590f722eab292` (2026-08-27, “refactor(core): use environment driver namespace”).

### OpenCode upstream issues and pull requests (GitHub API, accessed 2026-10-06)

<a id="upstream-45612"></a>[#45612: Allow plugins to register custom WorkspaceDriver providers](https://github.com/anomalyco/opencode/issues/45612) — open, assigned; requests supported provider registration.

<a id="upstream-42184"></a>[#42184: shell permission scanning on runtimes without tree-sitter WASM (workerd)](https://github.com/anomalyco/opencode/issues/42184) — open; identifies the workerd parser limitation.

<a id="upstream-52978"></a>[#52978: read workspace files through environment](https://github.com/anomalyco/opencode/pull/52978) — open against `v2`.

<a id="upstream-52979"></a>[#52979: resolve ripgrep in workspace placement](https://github.com/anomalyco/opencode/pull/52979) — open against `v2`.
