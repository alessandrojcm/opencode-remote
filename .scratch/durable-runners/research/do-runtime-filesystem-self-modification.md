# Runtime-mutable storage for self-modification in a DO

## Answer (TL;DR)

- **No: the stock `@opencode/sdk/workerd` profile cannot presently load runtime-written Customizations.** It supplies configuration as an inline string, replaces `FileSystem` with operations that fail, and replaces config-plugin discovery with an empty source; only plugins bundled with the Worker or supplied to `OpenCodeWorkerd.create()` exist at boot. [OpenCode `packages/server/src/workerd.ts:19-36, 75-88`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts)
- `node:fs` is now available to compatible Workers, but it is **not durable storage**: `/bundle` is read-only and `/tmp` is request-private, in-memory, and disappears after that request. It therefore cannot be the Brain's Customization store or a cross-request plugin directory. [Cloudflare `node:fs` docs](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/)
- Use the Brain's SQLite-backed Durable Object storage for a small, transactional per-User Customization registry and source/text blobs (or metadata that points to R2). It is private to the Object, strongly consistent, and durable across eviction/restart; however the 2 MB key/value/row constraint and 10 GB-per-Object paid-plan cap make it a poor general repository/filesystem substitute. [DO storage best practices](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/); [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- Use R2 for larger immutable revision blobs or assets, addressed by content hash/version and referenced transactionally from DO SQLite. R2 gives `get`/`put`/`list`, and successful writes and deletes are strongly consistent, but it is an object store, not a POSIX filesystem or a JavaScript module loader. [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- Skills are the feasible first Customization: upstream discovery is directory- and `FSUtil`-based, but the internal `Skill` registry is transformable/reloadable. A Brain-specific bundled bridge plugin could fetch persisted skill text from SQLite/R2, parse/validate it, register it, and reload the registry—this requires an OpenCode integration change rather than using stock workerd discovery. [OpenCode `packages/core/src/config/plugin/skill.ts:105-188`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/config/plugin/skill.ts); [OpenCode `packages/core/src/skill.ts:74-125`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/skill.ts)
- Runtime plugin **source** is not supported by the stock profile. Dynamic Workers / Worker Loader can execute JS modules provided at runtime and can retrieve code from remote storage on cold starts, but this runs that code as a separate Worker; it does not dynamically import a plugin into the existing OpenCode Brain isolate. A bridge/RPC plugin protocol and a Worker-ID-by-content-hash activation model would be new architecture. [Dynamic Workers API](https://developers.cloudflare.com/dynamic-workers/api-reference/)
- Cloudflare Artifacts is Git-compatible durable repository storage, not a mounted filesystem: the Worker binding can create/import/fork repos, inspect commit/tree/blob history and read a file, while standard Git clients clone/push through its HTTPS remote using short-lived repo tokens. It is potentially useful for versioning/auditing Customizations, but it does not solve in-isolate OpenCode discovery/loading. [Artifacts Worker binding](https://developers.cloudflare.com/artifacts/api/workers-binding/); [Artifacts Git protocol](https://developers.cloudflare.com/artifacts/api/git-protocol/)
- OpenCode V2's normal self-customization is disk-based: skills live in `skills/<name>/SKILL.md`; agents are Markdown in `agents/`; local plugins are JS/TS in `plugins/`; config comes from JSON/JSONC files plus directories. It watches and reloads local skill/plugin sources in normal runtimes, but these mechanisms depend on filesystem and watcher services that the workerd profile intentionally removes. [OpenCode skill docs](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/skills.mdx); [plugin docs](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/plugins.mdx); [config docs](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/config.mdx)

## Findings

### Worker and Durable Object storage are not a runtime disk

Cloudflare's `node:fs` VFS is available under `nodejs_compat` (automatically with sufficiently recent compatibility dates). Its initial filesystem has read-only bundled modules in `/bundle`, writable `/tmp`, and device files. `/tmp` is explicitly non-persistent, unique to a request, and held in memory; it is unavailable to concurrent or later requests. The API also lacks `fs.watch`/`fs.watchFile`, globs, durable timestamps, permissions, and ownership. [Cloudflare `node:fs` docs](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/)

Consequently, even if OpenCode's normal Node filesystem implementation could be bundled for workerd, writing a skill or plugin to `/tmp` could not survive the next DO event or eviction and could not participate in reliable change detection. The deployed bundle cannot be written. This is incompatible with the stated requirement that a Customization persists independently of a Devbox. [Cloudflare `node:fs` docs](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/)

DO storage is the durable option directly beside the Brain. Cloudflare documents each DO's attached storage as private, transactional, and strongly consistent; inactive/redeployed objects lose in-memory state, so data that must survive needs the Storage API. SQLite-backed DOs have a 2 MB maximum key/value pair and SQL string/BLOB/table-row size, and (on Workers Paid) 10 GB maximum storage per Object. [DO storage best practices](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/); [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)

**Recommendation:** store a per-User Customization manifest and small revisions in the Brain DO's SQLite database: stable ID, kind, logical name, source/content hash, active revision, timestamps, validation/activation state, and rollback lineage. Keep the write plus manifest/version-pointer update in the DO's serial, transactional path. Use R2 objects keyed by User + Customization + immutable content hash when sources or associated files exceed the practical SQLite-row budget. R2's Worker binding supports object `get`, `put`, `delete`, and lexicographic/paginated `list`; successful writes/deletes are strongly consistent. [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

This is a storage design, not a drop-in filesystem: neither DO Storage nor R2 exposes paths, directory walking, file URLs, Node module resolution, or filesystem watching. An adapter must provide the manifest/list/read semantics OpenCode needs. [DO storage best practices](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/); [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

### What OpenCode V2 changes on disk in its normal profile

Normal V2 discovery is filesystem-oriented:

- Skills: one `SKILL.md` inside one named folder, conventionally `.opencode/skills/<name>/SKILL.md` or `~/.config/opencode/skills/<name>/SKILL.md`, alongside Claude/agent-compatible skill roots. Project discovery walks from cwd to the Git worktree. [OpenCode `packages/web/src/content/docs/skills.mdx:11-30`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/skills.mdx)
- Plugins: JS/TS files in `.opencode/plugins/` or `~/.config/opencode/plugins/`, automatically loaded at startup; npm plugin packages may be listed in config and are installed with Bun at startup. Local plugin dependencies use a `package.json` in the configuration directory. [OpenCode `packages/web/src/content/docs/plugins.mdx:18-25, 46-50, 74-100`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/plugins.mdx)
- Agents: Markdown files in `.opencode/agents/` or `~/.config/opencode/agents/`; the filename becomes the agent identifier. [OpenCode `packages/web/src/content/docs/agents.mdx:188-216`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/agents.mdx)
- Config: JSON/JSONC documents in the global/project paths, with loaded configuration directories (`agents/`, `commands/`, `modes/`, `plugins/`, `skills/`, `tools/`, `themes/`) and the inline content layer. [OpenCode `packages/web/src/content/docs/config.mdx:27-59`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/web/src/content/docs/config.mdx)

The implementation confirms that local skill loading scans filesystem roots, reads files through `FSUtil`, and subscribes through `Watcher`; changes debounce then rescan and invoke `ctx.skill.reload()`. The generic plugin supervisor likewise obtains local source operations from `ConfigPluginSource`, watches changes, and activates new plugin generations. [OpenCode `packages/core/src/config/plugin/skill.ts:36-45, 105-188`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/config/plugin/skill.ts); [OpenCode `packages/core/src/config/plugin/source.ts:35-99, 122-188`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/config/plugin/source.ts); [OpenCode `packages/core/src/plugin/supervisor.ts:116-237`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/plugin/supervisor.ts)

The workerd profile expressly substitutes unavailable `FileSystem`, `FileSystemSearch`, and `Pty` services; every filesystem read/list/find/write defects. It also replaces `ConfigPluginSource` with an empty implementation, whose operations are always empty and changes never arrive. Its server option only accepts inline configuration content. Thus, **stock workerd cannot discover skills, local agents, or config directories from DO/R2, and cannot discover or hot-reload source plugins from them.** [OpenCode `packages/server/src/workerd.ts:38-46, 61-88, 109-125`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts); [OpenCode `packages/core/src/config/plugin/source.ts:101-110`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/core/src/config/plugin/source.ts)

The supported workerd customization surface is instead compile-time: `OpenCodeWorkerd.create()` accepts a `plugins` array, and the Cloudflare guide says these plugins must be bundled with the Worker. [OpenCode `packages/sdk/src/workerd.ts:9-31`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/workerd.ts); [OpenCode Cloudflare SDK guide `services/www/src/docs/content/build/sdk/cloudflare.mdx:58-84`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/services/www/src/docs/content/build/sdk/cloudflare.mdx)

### Artifacts is Git storage, not Brain-local mutable code loading

Artifacts provides a Workers binding for repository creation/import/fork/delete, metadata, token issuance, Git objects, path-based file reads, and commit history. A repository also has a standard HTTPS Git remote, so a regular Git client can clone/fetch/pull/push using its short-lived read/write repo token. [Artifacts Worker binding](https://developers.cloudflare.com/artifacts/api/workers-binding/); [Artifacts Git protocol](https://developers.cloudflare.com/artifacts/api/git-protocol/)

Its present limits are 1 GB per repo, 32 MB per blob/file, 1 TB per account (raiseable), and 2,000 requests/10 seconds for both namespace control plane and each repository's Git endpoint. It requires Workers Paid; billing beginning 14 October 2026 is 10,000 monthly operations then $0.15/1,000, plus 1 GB-month then $0.50/GB-month. [Artifacts limits](https://developers.cloudflare.com/artifacts/platform/limits/); [Artifacts pricing](https://developers.cloudflare.com/artifacts/platform/pricing/)

Artifacts could be an optional append-only/auditable Git remote for Customization revisions, especially if a Devbox already uses standard Git. It is not a solution for the Brain to execute live plugin source: the binding's documented content API is read-only (`readFile`, `readBlob`, object/commit/tree inspection), and the actual mutations use Git data-plane clients; neither gives OpenCode workerd filesystem discovery nor runtime module import. [Artifacts Worker binding](https://developers.cloudflare.com/artifacts/api/workers-binding/); [OpenCode `packages/server/src/workerd.ts:75-88`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts)

### Dynamic Workers can execute code, but not as native OpenCode plugins

Worker Loader's `load(code)` creates a fresh Dynamic Worker for supplied code, while `get(id, callback)` can cache isolates and invokes the async callback to obtain code (including from remote storage) when it must start an isolate. Cloudflare requires identical code for an ID; use a revision/hash in a new ID when code changes. `WorkerCode` supplies a main module plus a module-content dictionary, optional restricted outbound network, and explicitly selected/serialized bindings. [Dynamic Workers API](https://developers.cloudflare.com/dynamic-workers/api-reference/)

This makes a viable **separate execution plane** for a Customization written by the agent: persist reviewed source in DO/R2, compile/validate it outside the Brain, load it under a content-hash Worker ID, deny outbound networking by default, and expose only narrow capability/RPC bindings. But it cannot directly instantiate an `@opencode/plugin` module inside the Brain's already-created plugin supervisor. That conclusion follows from the loader returning a separate `WorkerStub`/entrypoint and from OpenCode workerd deliberately accepting only precompiled SDK/instance plugins with empty disk-source discovery. [Dynamic Workers API](https://developers.cloudflare.com/dynamic-workers/api-reference/); [OpenCode `packages/sdk/src/workerd.ts:9-31`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/sdk/src/workerd.ts); [OpenCode `packages/server/src/workerd.ts:75-88`](../../../.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts)

Dynamic Workers are paid-plan-only. Current included monthly usage is 1,000 unique Dynamic Workers/day, 10 million requests, and 30 million CPU-ms; excess unique Dynamic Workers cost $0.002 each/day, with request and CPU rates given separately. `.load()` counts per invocation, so content-hash `get()` is essential if this is used. [Dynamic Workers pricing](https://developers.cloudflare.com/dynamic-workers/pricing/)

### Unverified item

**UNVERIFIED:** Namespace's first-party documentation/API details were not discoverable from its public documentation in this focused session. No conclusion here relies on Namespace for Customization persistence: its throwaway Devbox lifecycle conflicts with the map's requirement that Customizations persist independently of a Devbox.

## Implications for the map

- **Ticket 14 — Customization storage and loading:** blocked by this ticket for a real reason: choose a versioned SQLite manifest + R2 blob architecture (with Artifacts optional for Git audit/export), then define activation, rollback, validation, and per-User ownership. Do not promise a mounted durable filesystem or automatic OpenCode reload.
- **Ticket 02 — OpenCode remote execution seam:** the required seam is broader than tool execution. It needs a Brain-side Customization source/registry seam: at minimum a non-filesystem skill provider; for plugins, a deliberately constrained bridge protocol to separately executed Dynamic Workers or an upstream workerd extension.
- **Ticket 05 — Cloudflare agent primitives:** Artifacts and Dynamic Workers are candidates, but neither replaces DO SQLite/R2 as the authoritative per-User Customization store. Artifacts is Git/audit-oriented; Dynamic Workers is isolated runtime execution with paid-plan and per-revision cost implications.
- **Ticket 07 — Devbox workspace persistence** and **Ticket 11 — Devbox lifecycle policy:** keep Project code/worktree persistence and transient Devbox files separate from Brain Customizations. A Devbox can author/push Project code, but it must not be the source of truth for skills/plugins that survive its destruction.
- **Ticket 09 — Durable Object topology** and **Ticket 10 — auth and User isolation:** the Customization manifest namespace and R2 key prefix must be bound to the owning User/Brain; Dynamic Worker bindings must expose only that User's scoped RPC capabilities.
- **New question worth ticketing:** define a safe *activation contract* for agent-authored code: source schema, static/build validation, capability allowlist, activation health check, revision pinning/content-hash IDs, failure isolation, and rollback. A bad in-process plugin currently risks the Brain; a Dynamic Worker bridge changes the risk boundary but needs a complete protocol.
- **Out of scope for the minimal slice unless required for audit:** hosting Customizations in Artifacts. It adds Git-token handling and an additional paid service while DO SQLite + R2 already provide durable authoritative source/revision storage.

## Sources

### OpenCode V2 source (branch `v2`)

- `packages/server/src/workerd.ts:19-125` — workerd configuration and intentionally unavailable filesystem/plugin source.
- `packages/sdk/src/workerd.ts:9-31` — workerd SDK create options.
- `services/www/src/docs/content/build/sdk/cloudflare.mdx:5-84` — supported Cloudflare workerd initialization/customization.
- `packages/core/src/config/plugin/skill.ts:36-188` — filesystem skill scan/watch/reload.
- `packages/core/src/config/plugin/source.ts:35-110, 122-188` — filesystem plugin source and empty replacement.
- `packages/core/src/plugin/supervisor.ts:116-237` — plugin activation/reload path.
- `packages/core/src/skill.ts:55-125` — skill prepare and mutable registry.
- `packages/web/src/content/docs/skills.mdx:6-30` — skill locations/discovery.
- `packages/web/src/content/docs/plugins.mdx:18-100` — plugin locations/loading/dependencies.
- `packages/web/src/content/docs/agents.mdx:188-216` — agent Markdown locations.
- `packages/web/src/content/docs/config.mdx:27-59, 119-150` — config and config-directory discovery.

### Cloudflare first-party documentation

- [Workers `node:fs` virtual filesystem](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/)
- [Durable Object storage best practices](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/)
- [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [R2 Workers API reference](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- [Artifacts Workers binding](https://developers.cloudflare.com/artifacts/api/workers-binding/)
- [Artifacts Git protocol](https://developers.cloudflare.com/artifacts/api/git-protocol/)
- [Artifacts limits](https://developers.cloudflare.com/artifacts/platform/limits/)
- [Artifacts pricing](https://developers.cloudflare.com/artifacts/platform/pricing/)
- [Dynamic Workers overview](https://developers.cloudflare.com/dynamic-workers/)
- [Dynamic Workers / Worker Loader API](https://developers.cloudflare.com/dynamic-workers/api-reference/)
- [Dynamic Workers pricing](https://developers.cloudflare.com/dynamic-workers/pricing/)
