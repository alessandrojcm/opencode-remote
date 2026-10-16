# Where Brain plugins and Brain-wide settings load from

Type: grilling
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Loading Brain plugins outside the Config repos](15-brain-plugins-outside-config-repos.md). **Redrafted 2026-10-15 for [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md).** The original question chose between two documented placements for stock `opencode serve`:

- **A:** `~/.config/opencode/plugins/`, excluded from Git in the clone;
- **B:** a product-owned `/opencode.json`.

Both are workarounds for not owning the server process. Under ADR 0004 we own it, which opens a third option. The shell hook is also gone, because the routed seams replaced it.

**Option C: our server contributes the Brain plugins itself.** OpenCode's plugin supervisor builds every Location's plugin generation from three sources, in this order: its internal plugins, then embedder plugins from `SdkPlugins.Service`, then Instance plugins (`packages/core/src/plugin/supervisor.ts:151-161`, at `46172108`). `SdkPlugins.register` publishes an update, and every booted Location reloads (`packages/core/src/plugin/sdk.ts`). `createRoutes` already includes `SdkPlugins.node` (`packages/server/src/routes.ts:64`). So our server can call `register` at boot for:

- the Sandbox lifecycle plugin;
- the Task plugin;
- the MCP OAuth relay;
- the Secrets RPC;
- backup coordination, if the backup falls back to a daily copy.

Under C, nothing lives in the User's Config repos or in a root `/opencode.json`. The plugins reach every Location, including `~/.config/opencode`, and they ship and update with the server release. Two things C doesn't fix on its own:

- **Config can still switch them off.** A `remove` operation (`-*`, `-<id>`, `-prefix.*`) removes any plugin whose ID isn't in the hard-coded `PluginInternal.guarded` set (`packages/core/src/plugin/internal.ts:272-274`, `supervisor.ts:39-44`). Embedder plugins aren't guarded. The seams server already decorates `ConfigPluginSource.node` to mirror `.opencode/` (ticket 22). That same decoration could drop `remove` operations that target Brain plugin IDs. It's another internal node to re-check on each upgrade.
- **Nothing here has run yet.** The SDK path is read from source, not exercised. Check it on the seams server, at the pinned release, before deciding.

Settle:

1. **Placement:** C, with or without guarding the plugins against `remove`, or fall back to A or B. Weigh what "Roll back config", a fresh clone of a Config repo, and a Brain rebuild do to each option. Under C, all three leave the Brain plugins alone.
2. **Brain-wide settings** such as `worktree.directory`. Is each one a default the User may override per Project, or a value the product enforces? Owning the server makes enforcement possible: we could decorate the config node, or set a value at boot. Decide which settings are which. `worktree.directory` may not need a setting at all if the seams route OpenCode's data-dir worktrees per Project (ADR 0004, last consequence).
3. **Disabled Brain plugins:** if they stay disableable, what happens when a Project turns off the lifecycle or Task plugin, and should the Control plane detect and report it? Under ADR 0004 a disabled plugin no longer moves commands to the Brain, because routing is in the seams. So the stakes are lower than with the shell hook.
4. **The Control plane's RPC Location:** plugin RPC is per Location (`x-opencode-directory`). Which directory does the Control plane call, and must it keep that Location active so the Task plugin always has an instance? Embedder plugins load at every booted Location, so this is only about which Location is guaranteed to be booted.

A short probe on the seams server (`spike/path-routed-seams`) should come before the final choice. It covers four things: `register` from our server reaching a cold Location and `~/.config/opencode`; `"plugins": ["-*"]` removing an embedder plugin, and the `ConfigPluginSource` guard stopping it; RPC at the chosen control Location before any Project exists; and what a live re-`register` does to Locations that are running a turn.

## Comments

- 2026-10-13, from [Credentials and rebuild](04-credentials-and-rebuild.md#answer): new Brain plugins and a second Service to place.
  - **New Brain plugins:**
    - an MCP OAuth relay: RPC that passes `code` and `state` to OpenCode's loopback listener, holds a Sprite Task while a login is pending, and flags remote MCP servers missing `oauth.redirect_uri` or `oauth.callback_port`;
    - Secrets RPC, which sets, replaces and removes fnox values and pushes;
    - backup coordination, if the backup falls back to a daily copy.
  - **Litestream** runs as a second Sprite Service beside `opencode serve`, not as a plugin.
  - **The bootstrap script** installs all of these on every new Brain, so placement A or B has to survive a fresh build as well as "Roll back config".

## Answer

Resolved 2026-10-15 by grilling with the User. **Option C: our server registers the Brain plugins itself** through `SdkPlugins.register`. Nothing goes in a Config repo or a root `/opencode.json`. Options A and B are dropped.

1. **What's a Brain plugin and what's server code.** Anything that reacts to Sessions, tools or permissions is a Brain plugin: the Sandbox lifecycle, the Task hold, the MCP OAuth relay, Secrets RPC, and backup coordination if it's needed. These stay on the documented plugin API, so only the registration call is internal. The server's own code covers only what doesn't touch OpenCode: PWA assets, health checks, and the restart and update path.
2. **Brain-wide settings.** A setting is enforced only if changing it would put files or processes on the Brain or break a Reset. Everything else is a product default at the lowest precedence, and the User's config can override it. **No setting qualifies today**, so nothing is enforced. When the first one turns up, enforcement means wrapping the config node.
3. **`worktree.directory` isn't a setting.** The seams route OpenCode's data-dir `worktree/<id>/` per Project, alongside `snapshot/<projectID>/` (ADR 0004's last consequence). The stock layout stays, and the User can still set `worktree.directory`.
4. **Guarding.** A Brain plugin is guarded if losing it breaks the app, Control plane features included: `brain.task`, `brain.lifecycle` (its RPC), `brain.oauth`, `brain.secrets`, and backup coordination if it exists. The seams server's existing `ConfigPluginSource` wrapper keeps guarded IDs on against any `remove` operation (`-*`, `-<id>`, `-prefix.*`) that would match them. As [ticket 24](24-probe-brain-plugin-registration.md#answer) corrected, it does this by appending `add <id>` after the config operations, not by dropping the remove, which would also undo the User's other removals. The agent-facing Reset tool is split out as `brain.reset-tool` and can be switched off. The escape hatch for debugging is a server flag, not config.
5. **The Control plane's RPC Location is `/srv/brain`**, a directory on the Brain that holds nothing else. Every Control plane call goes there, and Project-scoped calls (Reset, destroy) take the Project as an argument. So a Project's config can never break a Control plane call; only the User's global config reaches that Location, and the guard covers it. The server boots `/srv/brain` at startup, so a `brain.task` instance always exists and sees every turn's events, even in a Project that switched everything off.
6. **Brain plugins hot-reload.** They ship as separate files beside the server bundle, and the server's loader imports them (cache-busted) and calls `register`. A version check refuses plugins built for another server version. Each Brain plugin rebuilds its state when it starts: busy Sessions and pending OAuth logins. The server passes busy Sessions in as a host function, because the plugin API has no `session.active`. The registry closes the old instance before it starts the new one, so `brain.task` leaves the Task held on unload rather than releasing it ([ticket 24](24-probe-brain-plugin-registration.md#answer)). A server restart needs the same.
7. **Self-modification is ordinary product development.** The product repository is a Project like any other, with its Working copy on a Sandbox. Changes reach the Brain only through a product release (CI/CD). A release hot-reloads the Brain plugins; a change to the server itself needs a restart. `CONTEXT.md`'s Brain plugin entry now says this.

Deferred by the User: how CI delivers a release to the Brain (push through the Control plane to a `brain.deploy` RPC, or the Brain pulls), and recovering when a release breaks deploys. Both are in the map's "Not yet specified".

Verified on 2.0.29 in [Probe Brain plugin registration on the seams server](24-probe-brain-plugin-registration.md#answer). All four points hold. The two corrections (how the guard works, and `brain.task` not releasing on unload) are written into points 4 and 6 above. It also found two new facts:
- Reloading one Brain plugin restarts every plugin after it in every Location.
- A cold Location's first `/api/plugin` lists no plugins.
