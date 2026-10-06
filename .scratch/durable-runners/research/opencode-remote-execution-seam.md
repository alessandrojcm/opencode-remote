# OpenCode V2 remote execution seam

## Answer (TL;DR)

- OpenCode V2 already has a first-class **workspace placement** seam: a `Location.Ref` is an absolute `directory` plus an optional `workspaceID`; a Location with a workspace ID obtains its `Environment` from `Workspace.connect()` rather than the local process. A per-Session Devbox should therefore be represented by one Workspace ID and a stable in-Devbox absolute Project directory. [schema/location.ts:8-12](#source-opencode-schema-location), [core/environment/environment.ts:18-34](#source-opencode-environment)
- A Namespace-backed Workspace driver is the natural remote adapter. Its `create`, `connect`, `suspendForIdle`, and `destroy` contract is explicitly provider-owned and persists opaque JSON binding data; `connect` returns a remote process spawner plus optional remote file-operation overrides. [core/workspace/driver.ts:9-61](#source-opencode-workspace-driver), [core/environment/driver.ts:4-7](#source-opencode-environment-driver)
- The model-facing `read`, `glob`, `grep`, `write`, `edit`, and `patch` tools mostly already use `Environment.files` and/or a process-backed `Ripgrep`; with the Workspace driver, those operations can run against the Devbox without replacing each tool. `Ripgrep` explicitly says hosted environments resolve `rg` through their driver image. [core/tool/read-filesystem.ts:391-402](#source-opencode-read-filesystem), [core/tool/plugin/glob.ts:44-119](#source-opencode-glob-tool), [core/ripgrep.ts:117-122](#source-opencode-ripgrep)
- The standard `FileSystem` and `FileSystemSearch` services are still separate Location-scoped services. In the workerd profile they are deliberately replaced with fail-fast stubs, so filesystem HTTP endpoints/navigation require custom remote implementations (or a source change) in addition to `Environment.files`. [server/workerd.ts:75-88](#source-opencode-workerd), [core/filesystem.ts:90-100](#source-opencode-filesystem), [core/filesystem/search.ts:184-200](#source-opencode-filesystem-search)
- The shell tool’s command execution reaches `Environment.spawner`, so a Workspace driver can supply remote command execution. But the stock `Shell` service itself creates and reads output files via Node `fs` in the Brain; this is not a complete workerd-safe remote shell. Replace `Shell` with a Devbox execution-ID/output proxy, or fork/adapt that service. [core/shell.ts:119-140](#source-opencode-shell), [core/shell.ts:292-347](#source-opencode-shell)
- `Pty` is wholly local native-PTY state today (including a local process and in-memory two-MiB output buffer), while workerd stubs it. A remote PTY requires a replacement `Pty.Service` that maps create/write/resize/attach/delete to a Devbox terminal/execution transport; Namespace’s documented `devbox ssh` is interactive and forwards stdin, whereas `exec`/`logs` provides a durable noninteractive execution model. [core/pty.ts:81-89](#source-opencode-pty), [core/pty.ts:166-245](#source-opencode-pty), [Namespace Devboxes for Coding Agents](https://namespace.so/docs/devbox/agents)
- `Vcs` and `Snapshot` cannot be restored merely by enabling the Workspace driver: workerd substitutes no-op implementations. The normal Snapshot implementation depends on local `FSUtil` and `Git` repositories; Vcs providers run with a Location directory/worktree scope. Implement remote VCS/snapshot RPCs behind replacement services (or deliberately defer snapshots), rather than attempting to install a VCS plugin over the workerd no-op. [server/workerd.ts:93-106](#source-opencode-workerd), [core/snapshot.ts:72-127](#source-opencode-snapshot), [core/vcs.ts:58-80](#source-opencode-vcs)
- `@opencode/sdk` exposes Workspace providers only through the **Effect** workerd API (`workspaceProviders`). The documented Promise `OpenCodeWorkerd.create` accepts bundled plugins and instances but no workspace-provider/replacement option; it also composes the profile replacements internally. A production Brain needing the remaining service replacements must use/fork the lower-level embedding path or upstream an SDK option—plugins alone are not the documented Layer replacement mechanism. [sdk/effect/workerd.ts:10-21](#source-sdk-effect-workerd), [sdk/promise.ts:20-23](#source-sdk-promise), [sdk/internal/host.ts:17-45](#source-sdk-host), [SDK Cloudflare documentation source](#source-sdk-cloudflare-docs)

## Findings

### The existing remote-placement model

`Location.Ref` has precisely two routing dimensions: required absolute `directory` and optional `workspaceID`. `Location.boundNode` resolves the Project from the directory but preserves `workspaceID`; the Location service map caches the full pair, so the same directory in two Workspace IDs is a distinct service graph. [schema/location.ts:8-12](#source-opencode-schema-location), [core/location.ts:19-38](#source-opencode-location), [core/location-service-map.ts:38-44](#source-opencode-location-map)

When the Location has `workspaceID`, `Environment` calls `Workspace.connect(workspaceID)` and exposes the resulting driver's `files` and `spawner`; without it, it uses the local driver. `Workspace.connect` creates an Effect `ChildProcessSpawner` which delegates each spawn to that remote Environment driver. The Workspace layer stores provider and opaque binding in the database, coalesces provisioning, and has idle suspension/destroy lifecycle hooks. This is directly compatible with a Devbox binding containing Namespace Devbox identity, repository root, and any execution credentials/lease metadata. [core/environment/environment.ts:18-34](#source-opencode-environment), [core/workspace.ts:113-181](#source-opencode-workspace), [core/workspace.ts:254-290](#source-opencode-workspace), [core/workspace/driver.ts:26-61](#source-opencode-workspace-driver)

**Recommended mapping:** create one Workspace for a Session; set that Session's Location to `{ directory: "/workspaces/<project>", workspaceID: <session-devbox-workspace> }`; create/provision the Workspace before its first tool step; and destroy it when the Session ends or the Devbox lifecycle policy declares it idle. The stable directory is a path *inside* the Devbox, not a DO-local path. This follows the source’s remote workspace model, but the exact root path and timing policy are product decisions, not prescribed by OpenCode. [core/environment/environment.ts:24-33](#source-opencode-environment), [core/workspace/driver.ts:37-61](#source-opencode-workspace-driver) **UNVERIFIED:** Namespace’s actual repository root for the desired API/image; its documentation examples use `/workspaces/<repo>`. [Namespace Devboxes for Coding Agents](https://namespace.so/docs/devbox/agents)

### What the built-in tools use

The agent-facing file tools are not uniformly built on `FileSystem.Service`:

- `read` uses `ReadToolFileSystem`, whose implementation delegates read/list to `Environment.files`; its instruction-discovery side path still uses `FSUtil` in the Brain. [core/tool/plugin/read.ts:29-105](#source-opencode-read-tool), [core/tool/read-filesystem.ts:391-402](#source-opencode-read-filesystem)
- `glob` and `grep` validate paths through `Environment.files`, then execute `Ripgrep` at the resolved remote directory. `Ripgrep` obtains `Environment.spawner` and runs its binary there. [core/tool/plugin/glob.ts:44-119](#source-opencode-glob-tool), [core/tool/plugin/grep.ts:63-145](#source-opencode-grep-tool), [core/ripgrep.ts:102-161](#source-opencode-ripgrep)
- `write`, `edit`, and `patch` use `Environment.files` through `FileMutation`. [core/tool/plugin/write.ts:46-95](#source-opencode-write-tool), [core/tool/plugin/edit.ts:109-158](#source-opencode-edit-tool), [core/tool/plugin/patch.ts:67-149](#source-opencode-patch-tool)

Consequently, a remote Environment driver should implement the complete `FilesImpl` contract—read (including ranges), write, lstat-like stat, list, remove, move, and mkdir—and a faithful streaming `ChildProcessSpawner`. The default local driver defines the expected symlink behavior and error distinctions. [core/environment/files.ts:31-50](#source-opencode-environment-files), [core/environment/local.ts:8-73](#source-opencode-environment-local)

Namespace documents a compatible command primitive: `devbox exec` gives every execution an ID and retains its output; detached executions survive the caller connection and `devbox logs` can replay/follow output and report completion. It documents `devbox ssh` for terminal/stdin use. The Workspace driver should adapt the Namespace API/transport directly rather than invoking its CLI from the Brain. The last sentence is an architectural recommendation; **UNVERIFIED** from Namespace documentation whether the required programmatic API has a streaming terminal endpoint with the exact semantics `Pty.attach` needs. [Namespace Devboxes for Coding Agents](https://namespace.so/docs/devbox/agents)

### Services that the workerd profile disables

The profile replaces `CrossSpawnSpawner` with `EnvironmentUnavailable`, `FileSystem`, `FileSystemSearch`, and `Pty` with unavailable services, and `Snapshot`/`Vcs` with no-op services. It also disables file watcher/fff, config directory plugin discovery, and stdio MCP. [server/workerd.ts:19-36](#source-opencode-workerd), [server/workerd.ts:61-88](#source-opencode-workerd), [server/workerd.ts:91-139](#source-opencode-workerd)

`FileSystem` resolves reads/lists relative to the Location and normally calls host `FSUtil`; its search service selects ripgrep for workspace-backed locations specifically because fff would index the wrong local server directory. Thus a remote file service can either implement the `FileSystem.Interface` methods against Devbox RPC or, where API compatibility permits, make its `find` delegate to remote `rg`. [core/filesystem.ts:102-210](#source-opencode-filesystem), [core/filesystem/search.ts:184-200](#source-opencode-filesystem-search)

`Shell` does route actual subprocess creation through `Environment.spawner`, but stores a command map and output file in the Brain's local filesystem. A remote replacement must retain shell ID/status/output cursor semantics and map cancellation/timeout to Namespace execution control; otherwise the stock shell cannot safely serve the workerd profile. [core/shell.ts:54-79](#source-opencode-shell), [core/shell.ts:254-347](#source-opencode-shell)

`Pty` is separate from Shell. Its public contract includes output replay/attach and live callbacks. The local implementation creates a native PTY, tracks local process IDs, and emits bus events, so a remote proxy needs all of those observable lifecycle semantics. [core/pty.ts:53-91](#source-opencode-pty), [core/pty.ts:166-313](#source-opencode-pty)

Normal Vcs is provider-based, but the workerd Vcs replacement's `transform` is a no-op and therefore does not retain a plugin-provided provider. Normal Snapshot creates/uses local Git repositories under global data and walks the local project worktree. Remote Vcs and snapshots therefore require replacements that operate in the Devbox (or an explicit supported upstream redesign), not a normal VCS plugin. [server/workerd.ts:93-106](#source-opencode-workerd), [core/vcs.ts:80-106](#source-opencode-vcs), [core/snapshot.ts:72-115](#source-opencode-snapshot)

### Supply mechanism and fork boundary

The internal embedded host can replace `WorkspaceDriver.node` from `workspaceProviders`; the Effect workerd SDK exposes that option. Its Promise workerd facade, which the Cloudflare documentation demonstrates, only forwards `plugins` and `instances` alongside profile options. [sdk/internal/host.ts:17-45](#source-sdk-host), [sdk/effect/workerd.ts:10-21](#source-sdk-effect-workerd), [sdk/workerd.ts:9-32](#source-sdk-promise-workerd), [SDK Cloudflare documentation source](#source-sdk-cloudflare-docs)

The workerd profile's `replacements()` is exported, but the public workerd SDK always supplies it as the embedded host's overrides; it exposes no additive `replacements` option. Bundled plugins can customize agents/models/tools/behavior, per the official documentation, but no documented plugin input accepts an Effect `LayerNode.Replacements` graph. Therefore:

1. a Namespace Workspace provider can be injected via the Effect SDK path without forking;
2. remote FileSystem, FileSystemSearch, Pty, Shell, Vcs, and Snapshot services require a lower-level embedding composition / local fork / upstream API change; and
3. plugins are appropriate for agent-facing policy and extra tools, not for swapping these core runtime services.

The source supports items 1–2; item 3 is the documented-extension conclusion. **UNVERIFIED:** whether a future or undocumented SDK surface adds additive workerd replacements. [server/workerd.ts:54-88](#source-opencode-workerd), [sdk/effect/workerd.ts:16-21](#source-sdk-effect-workerd), [sdk/internal/host.ts:23-45](#source-sdk-host), [SDK Cloudflare documentation source](#source-sdk-cloudflare-docs)

## Implications for the map

- **01 Namespace Devbox API:** validate Namespace APIs for the two distinct transports this seam needs: durable noninteractive execution (shell/rg/VCS) and interactive bidirectional terminal streaming (Pty). Also establish file RPC semantics for ranged reads, lstat vs follow-stat, listing, atomic writes/moves, deletion, and error translation.
- **07 Devbox workspace persistence:** OpenCode's Workspace is the closest existing abstraction, but it persists a provider binding in OpenCode’s database and expects reconnect/idempotent create. Decide whether each Session gets a Workspace record and how a DO eviction reconnects it; align this with the one-Devbox-per-Session constraint.
- **08 Brain-to-Devbox skeleton:** the spike should use the Effect workerd SDK with `workspaceProviders` first, prove a Session Location with `workspaceID`, and exercise `read`, `glob`, `grep`, `write`, and a simple foreground shell command. It must then explicitly demonstrate which services still fail under the workerd stubs.
- **03 DO runtime filesystem/self-modification** and **14 Customization storage/loading:** these are orthogonal to the remote Project directory. Config/plugin discovery remains disabled in workerd, and location-scoped `FSUtil` instruction discovery may still touch Brain-local storage; Customizations need a Brain-side loading mechanism, not Devbox persistence.
- **11 Devbox lifecycle policy:** map Workspace `suspendForIdle`/`destroy` to Devbox idle/end policy. Namespace’s documented ephemeral Devbox deletes its storage when stopped, which matches the map constraint but makes a persistent Workspace binding meaningful only until deliberate destruction.
- **New research ticket:** “Workerd remote service composition API” — choose whether to upstream an additive `replacements` option on `OpenCodeWorkerd.create`, use the Effect SDK/internal embedding despite package-boundary risk, or maintain a small source fork. Its acceptance criterion should include replacement implementations for Shell/Pty/FileSystem/Vcs/Snapshot.
- **Out of scope warning:** reproducing Snapshot/Vcs and full PTY semantics is substantially more than a simple Devbox command proxy. A minimal end-to-end slice can defer terminal UI and snapshot/revert only if the product specification explicitly accepts their absence; the current workerd profile otherwise makes them inert.

## Sources

### OpenCode V2 source (branch `v2`)

<a id="source-opencode-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts` lines 19-139.

<a id="source-sdk-promise-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/workerd.ts` lines 9-32.

<a id="source-sdk-effect-workerd"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/effect/workerd.ts` lines 10-21.

<a id="source-sdk-promise"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/promise.ts` lines 20-59.

<a id="source-sdk-host"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/internal/host.ts` lines 17-66.

<a id="source-sdk-cloudflare-docs"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/services/www/src/docs/content/build/sdk/cloudflare.mdx` lines 5-83.

<a id="source-opencode-schema-location"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/schema/src/location.ts` lines 8-27.

<a id="source-opencode-location"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/location.ts` lines 11-38.

<a id="source-opencode-location-map"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/location-service-map.ts` lines 38-44.

<a id="source-opencode-environment"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/environment/environment.ts` lines 11-41.

<a id="source-opencode-environment-driver"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/environment/driver.ts` lines 1-7.

<a id="source-opencode-environment-files"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/environment/files.ts` lines 31-50.

<a id="source-opencode-environment-local"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/environment/local.ts` lines 8-73.

<a id="source-opencode-workspace"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/workspace.ts` lines 113-181 and 254-323.

<a id="source-opencode-workspace-driver"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/workspace/driver.ts` lines 9-88.

<a id="source-opencode-filesystem"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/filesystem.ts` lines 90-210.

<a id="source-opencode-filesystem-search"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/filesystem/search.ts` lines 184-200.

<a id="source-opencode-read-filesystem"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/read-filesystem.ts` lines 391-402.

<a id="source-opencode-read-tool"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/plugin/read.ts` lines 29-105.

<a id="source-opencode-glob-tool"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/plugin/glob.ts` lines 44-119.

<a id="source-opencode-grep-tool"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/plugin/grep.ts` lines 63-145.

<a id="source-opencode-write-tool"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/plugin/write.ts` lines 46-95.

<a id="source-opencode-edit-tool"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/plugin/edit.ts` lines 109-158.

<a id="source-opencode-patch-tool"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/tool/plugin/patch.ts` lines 67-149.

<a id="source-opencode-ripgrep"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/ripgrep.ts` lines 102-161.

<a id="source-opencode-shell"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/shell.ts` lines 54-79 and 119-347.

<a id="source-opencode-pty"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/pty.ts` lines 53-91 and 166-313.

<a id="source-opencode-vcs"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/vcs.ts` lines 38-106 and 174-260.

<a id="source-opencode-snapshot"></a>`/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/snapshot.ts` lines 43-127 and 214-224.

### First-party documentation

- Namespace, [Devboxes for Coding Agents](https://namespace.so/docs/devbox/agents), accessed 2026-10-06.
