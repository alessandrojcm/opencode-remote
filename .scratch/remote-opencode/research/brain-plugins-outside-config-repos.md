# Loading Brain plugins outside the Config repos

**As of 2026-10-13.** This answers [Loading Brain plugins outside the Config repos](../issues/15-brain-plugins-outside-config-repos.md).

Sources:

- OpenCode V2 source at `/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2`, commit `46172108`;
- the V2 docs in `services/www/src/docs/content/`, especially `config.mdx`, `plugins.mdx`, `build/plugins/rpc.mdx`, and `build/client/index.mdx`;
- implementation paths and line numbers below are from that same commit.

No POC Brain probe was run. Anything marked **UNVERIFIED** has a settling test in [Tests that settle the UNVERIFIED items](#tests-that-settle-the-unverified-items).

## Answers

### Short answer

There is no documented, protected, product-owned server-plugin registry separate from OpenCode's config discovery. The best documented product-owned config source is a system-root `/opencode.json(c)` that points at a product directory, but OpenCode V2 source deliberately skips the upward config walk when the Location is exactly the global config directory. The documented global plugin directory `~/.config/opencode/plugins/` covers that Location and every other Location, but it sits inside the User's Config repo checkout and a later User config directive can disable its plugins. Therefore no documented candidate satisfies the hard requirement that Brain plugins be outside the Config repo and cannot be disabled by the User's config.

Plugin arrays **merge**, rather than replace. Merge does not make them immutable: ordered negative directives (`-plugin-id`, `-prefix.*`, or `-*`) can disable a custom Brain plugin. The only documented protected removals are OpenCode's two policy/Console built-ins, not product plugins.

The RPC route is `POST /api/rpc/{rpcID}/{method}` with `{ "input": ... }`. The requested Location is selected by `location[directory]` query or `x-opencode-directory` header; absent either, the server process working directory is used. RPC registrations belong to a Location's plugin runtime, not to one server-global registry. For the lifecycle plugin, the natural control Location is the existing `~/.config/opencode` directory, with that absolute directory sent in `x-opencode-directory`. That works with the documented global plugin directory, but the runtime test is still **UNVERIFIED**.

### Candidates

| Candidate | Shell hook on all Locations, including `~/.config/opencode` and `~/.agents` | Lifecycle RPC before a Project exists | Task plugin across every Session | Brain-wide `worktree.directory` | Update/reload | Result |
|---|---|---|---|---|---|---|
| 1. `/projects/.opencode/` | No. Only Locations below `/projects` discover it. | Can target an existing `/projects` Location before a Project directory exists, but does not cover the config Location. | Sees only turns from Locations where it is loaded; insufficient for Config-repo Locations. | Can set a shared value for Locations below `/projects`, but it is Project-tree config, not a source for all Brain Locations; descendant config can override it. | Product deployment updates local files; watched config changes reload without restart. | Partial; not global. |
| 2. `~/.config/opencode/plugins/` with `.git/info/exclude` | Yes, for Locations using the same Brain global config, including Locations at the config and skills repos. | Yes in principle; call the RPC at the existing `~/.config/opencode` Location. | Yes, through the global event stream; each active Location has its own plugin instance, so a listener may see the same event multiple times. | The plugin directory does not set this value. A global value must be placed in the User-owned config directory (or use candidate 4); conflicting User/project values override it. | Product setup must copy/update ignored local files. Watched config-directory changes reload automatically. | Closest practical plugin path, but physically inside the checkout and user-disableable. |
| 3. `opencode plugin add` package | Yes, if installed as a server plugin: the package is in global config and is loaded for Locations. | Yes, at a chosen Location after server activates that Location's plugins. | Yes, with the same per-Location/global-event-stream duplication caveat. | Still requires a config value; `plugin add` is not a separate settings layer. | `plugin add` edits global `opencode.json(c)`. Startup checks unpinned package updates but does not apply them; `opencode plugin update` applies the release and the server reactivates plugins live. | Not separate from, or independent of, User config. |
| 4. Other documented/system sources | A root-level `/opencode.json(c)` can point to an outside product plugin for ordinary Locations that discover it, but not for a Location exactly at the global config directory in this source version. `cli.json` is client-only. | RPC can be called at a Location where the plugin is activated; root config can serve `/projects` but does not solve the global-config-root case. | Same scope caveat: only active plugin instances can receive events. | `/opencode.json(c)` is the strongest documented product-owned settings file for normal Project Locations; a more-specific config can override it. | Product deployment updates the root config/plugin files. Current source watches explicitly configured absolute plugin paths and reactivates them live, but that external-path reload behavior is undocumented; use a server restart if relying only on documented guarantees. | Useful partial system-wide config, not an all-Location solution. No other documented managed server-plugin source was found. |

#### 1. `/projects/.opencode/`

OpenCode discovers `.opencode` directories walking upward from the Location directory. A `/projects/.opencode/plugins/` source therefore applies to Project Locations beneath `/projects`, not to a Location in `~/.config/opencode` or `~/.agents`. The directory can also carry `worktree.directory` for that tree; a more specific Project config has higher precedence. See the docs `config.mdx` heading **Locations** (lines 28–69), `plugins.mdx` headings **Discover** and **Reload** (lines 40–60 and 115–125), and `config.mdx` heading **Worktrees** (lines 450–478).

The RPC service is selected per requested Location, so `/projects` is a plausible pre-Project control Location if it exists and its `.opencode` config has loaded. This does not make the plugin available at the Config-repo Locations. A plugin file change under `/projects/.opencode` is in a watched config directory and reloads live; a Brain release process still has to deploy the new file.

#### 2. `~/.config/opencode/plugins/`, ignored by Git

This is the documented global local-plugin discovery directory (`plugins.mdx`, **Discover**, lines 53–60). Global configuration is included while each Location's config is assembled (`packages/core/src/config.ts:220–236`; global config discovery is in `packages/core/src/config/discovery.ts:23–29,52–65`). As a result, a server plugin there can attach the shell hook in project Locations and in Config-repo Locations, and its RPC can be available before a Project exists. Product deployment can put the source in the global plugin directory and exclude it from Git history with `.git/info/exclude`; OpenCode's watcher will reload changes under watched config directories (`plugins.mdx`, **Reload**, lines 115–125).

This is not fully outside the Config repo: the directory is inside the checkout at `~/.config/opencode`. `.git/info/exclude` hides files from Git; it does not relocate or protect them. A `git clean`, replacement of the clone, or product cleanup can affect those files, so the updater must preserve/reinstall them.

The plugin receives a Location-scoped context. OpenCode constructs one Location service graph per Location (`packages/core/src/instance.ts:147–159`; `packages/core/src/location-service-map.ts:9–18`), and plugin hook services are Location-scoped (`packages/core/src/plugin/hooks.ts:63–108`). The plugin host's `event.subscribe()` subscribes to the shared bus without filtering to the current Location (`packages/core/src/plugin/host.ts:255–264`; the bus is global at `packages/core/src/bus.ts:11,172`). That means a Task listener can observe events from all Locations, but every active Location instance of the plugin can receive those same events. It must be idempotent or coordinate ownership; OpenCode does not provide a single product-plugin instance across all Locations.

Config precedence remains a sharp edge. `plugins.mdx`, **Configure**, says applicable plugin arrays merge from lowest to highest precedence (lines 31–38); its **Control** section permits later `-id`, wildcard, and prefix removals (lines 68–81). Only `opencode.config.policy` and `opencode.provider.opencode` are protected. The source applies config plugin operations in order and excludes only guarded internal plugins from removal (`packages/core/src/plugin/supervisor.ts:27–57`). An external Brain plugin can therefore be disabled from the User's global or Project config by ID or wildcard.

#### 3. `opencode plugin add`

The CLI docs explicitly say `plugin add` adds the plugin to global configuration and `plugin remove` removes it (`cli/commands.mdx`, **plugin**, lines 255–291). For a server plugin, the implementation writes the spec into the global `opencode.json(c)` file (`packages/cli/src/commands/handlers/plugin/add.ts:26–35,52–73`). This is the User's config location, not a product-owned manifest. It does not provide an un-disableable source: plugin arrays merge and later negative operations still apply.

`plugins.mdx`, **Manage** and **Reload** (lines 84–120), documents `plugin update`; it also says startup checks for updates without changing the installed package. The update service installs the package and publishes a change (`packages/core/src/plugin/update.ts:51–69`); the per-Location supervisor listens for update changes and reactivates plugin generations (`packages/core/src/plugin/supervisor.ts:223–239`). A package release can therefore become active without restarting the server, but only when the explicit package update is run. An exact version or full Git commit stays pinned (`plugins.mdx`, lines 98–120).

#### 4. Other documented sources, including `/opencode.json(c)`

The config docs say OpenCode searches from the current directory to filesystem root and merges direct `opencode.json(c)` files from farthest to closest (`config.mdx`, **Locations**, lines 43–69). A product-owned `/opencode.json` can therefore provide a documented system-root config for Locations whose upward walk includes `/`, point at a plugin directory outside the Config repo, and set `worktree.directory`. More-specific files win matching settings. For plugin lists, operations merge in order, so a product add can follow a lower-precedence remove, but a later Project-level negative rule can still remove it. Current source also watches configured absolute plugin paths outside config roots (`packages/core/src/config/plugin/source.ts:45–72`) and the plugin supervisor activates on those changes (`packages/core/src/plugin/supervisor.ts:214–239`); this live-reload detail is **UNDOCUMENTED** for a product path outside the normal watched config roots, so it is not a recommendation under the hard constraint.

There is an important source-level exception: `packages/core/src/config/discovery.ts:33–36` skips the upward walk when `location.directory` resolves to the global config directory itself. So `/opencode.json` is not a complete solution for the expressly required Location `~/.config/opencode`. The docs do not call out this exception; do not treat a root config alone as the supported all-Location plugin mechanism. The same file is not a separate documented plugin-install API, only an ordinary discovered config file.

`cli.json` is not a server plugin source. The CLI settings docs say it controls terminal clients only and is separate from server/project settings (`cli/config.mdx`, opening paragraph and **Configuration file**, lines 6–35). The CLI plugin docs say CLI-only plugins remain active when connected to remote servers (`plugins.mdx`, **Terminal**, lines 127–135); that code runs on the client, cannot install server shell hooks or lifecycle RPC, and does not set server `worktree.directory`.

No documented second OpenCode config directory, arbitrary system plugin directory, or managed source for custom server plugins appeared in the V2 docs. `OPENCODE_CONFIG_DIR` is present in source at `packages/util/src/global.ts:77–80` but is **UNDOCUMENTED** and is rejected as a recommendation under the map's interface constraint. OpenCode's own built-in plugins are not a documented external loading surface; baking Brain plugins into OpenCode would cease to be the unchanged-product-plugin approach.

### Plugin RPC and Location

The docs expose plugin RPC over HTTP: `POST /api/rpc/{rpcID}/{method}`, JSON `{ "input": ... }`, response `{ "output": ... }` (`build/client/index.mdx`, **Plugin RPC**, lines 131–135; `build/plugins/rpc.mdx`, **Call → HTTP**, lines 162–181). The actual route is in `packages/protocol/src/groups/rpc.ts:12–28`.

The client docs allow an explicit `location.directory` on the method call; if omitted, the request follows base-location headers and then the server working directory (`build/client/index.mdx`, **Plugin RPC**, lines 78–100). The server source resolves `location[directory]` query first, then `x-opencode-directory`, then `process.cwd()` (`packages/server/src/location.ts:71–79`); the location middleware obtains services for that ref (`packages/server/src/location.ts:89–99`). RPC handler dispatch awaits plugin activation at that Location (`packages/server/src/handlers/rpc.ts:8–14`). RPC registration and its close lifetime are Location-scoped (`packages/core/src/rpc.ts:35–45,69–85,108–142,173–177`).

Thus the Control plane should send `x-opencode-directory: <absolute Brain control directory>` on the RPC request. For the global plugin-directory option, use the existing `~/.config/opencode` path, not a Project directory: it exists before the first Project and loads the global plugin source. The generic route does not require the Control plane to have created a Project record first. Whether this exact directory works as a live RPC Location on the POC Brain is **UNVERIFIED** below.

RPC **event subscriptions** differ from method calls: plugin docs say external clients receive plugin events from every Location and must inspect `event.location` (`build/plugins/rpc.mdx`, lines 202–231). The server plugin context's event stream also filters event types, not Location (`packages/core/src/plugin/host.ts:255–264`). Treat per-Location Task listeners as fan-out/duplicate delivery, not as a single singleton callback.

### Brain-wide `worktree.directory`

The setting is documented as a config field. A global `worktree.directory` applies to worktree creation, but relative paths resolve against each Project's saved canonical checkout; absolute paths are used as-is (`config.mdx`, **Worktrees**, lines 450–478). The global setting is lower precedence than a more specific Project value (`config.mdx`, **Locations**, lines 62–69). A product-owned `/opencode.json` can supply a default independently of the Config repo for ordinary Project Locations, but the User can override it in more-specific project config. A value inside the User's global config repo is not independent of that repo.

There is no separate documented Brain-wide server settings layer with protected precedence. Do not put this in `cli.json`; it is client-only. If “Brain-wide” means a default users may intentionally override per Project, `/opencode.json` is the best documented default source. If it means an immutable enforced value, no documented config source provides that guarantee.

### Recommendation

1. **Do not claim that vanilla documented OpenCode can provide protected Brain plugins outside the Config repo for every Location.** The source and docs expose no protected product plugin registry; config directives can disable custom plugins.
2. For a pragmatic POC, install the Brain plugin files in `~/.config/opencode/plugins/` and keep them out of the Config repo's Git history using `.git/info/exclude`. This is the only documented local plugin directory that reaches the exact Config-root Location as well as ordinary Project Locations. Make product setup own deployment/recovery of those files, and make Brain plugins fail visibly if disabled rather than silently claiming the invariant. It remains a local convention in a User-owned checkout, not an isolated product installation.
3. Add `/opencode.json` as product-owned config for `worktree.directory` and for ordinary locations if desired, but not as the sole plugin source: V2 source skips its upward scan at the exact global config directory. Keep the User free to override the setting in project config unless the map explicitly chooses enforcement.
4. Ask the map whether it accepts the global plugin directory's two compromises (physical placement in the Config-repo checkout and User-disableability). If not, the map must relax “vanilla documented interfaces only” or defer the all-Location protected Brain-plugin requirement pending an upstream supported managed plugin source. Do not use `OPENCODE_CONFIG_DIR` as a workaround: it is **UNDOCUMENTED**.

## Tests that settle the UNVERIFIED items

Use the POC Brain only; do not print secrets or tokens.

- **RPC control Location before a Project exists.** Deploy a harmless test RPC through the selected documented plugin source, then `POST /api/rpc/<id>/<method>` with `x-opencode-directory` set to the absolute `~/.config/opencode` directory and no Project present. Confirm plugin registration and response; repeat with `/projects` if considering candidate 1/root config. This settles whether the proposed control Location activates cleanly in the deployed server.
- **All-Location hook coverage.** In a disposable Brain plugin test, record a non-secret marker from its shell `create.before` hook while opening Locations at `~/.config/opencode`, `~/.agents`, and a Project under `/projects`. Confirm each has an active plugin instance and that the hook runs. This checks actual install layout and permissions as well as documented discovery.
- **Task event fan-out/duplicates.** Open two Locations, register a temporary event listener in each plugin instance, submit one turn in each Location, and compare event counts and `event.location`. Confirm whether all active instances see both turns and whether each sees duplicates before designing Task ownership/idempotency.
- **System-root config exception at runtime.** If `/opencode.json` is considered, use an isolated test config/plugin entry and verify it is loaded from a Project Location and not loaded when the requested Location is exactly `~/.config/opencode`. Source currently predicts the latter; this test documents the deployed V2 build's behavior.

## Implications and handoff

- Ticket 13's core decision stands: User Config repos are User-owned and Brain plugins must not depend on their contents. This research narrows that decision: OpenCode's global plugin directory is under `~/.config/opencode`, and both global and project config can disable a custom Brain plugin.
- The map's hard constraint rules out relying on `OPENCODE_CONFIG_DIR`; it also leaves no documented, protected server plugin root. The map needs a decision on the two candidate-2 compromises or an explicit no-go/defer.
- `/opencode.json(c)` is a newly surfaced, documented system-root configuration possibility, but its source-level exclusion at the global config directory prevents it solving every required Location by itself.
- Task plugin placement is not singleton: event visibility is cross-Location, while activation is per Location. Decide where to own Task state/deduplicate before relying on “one Brain Task per turn.”
