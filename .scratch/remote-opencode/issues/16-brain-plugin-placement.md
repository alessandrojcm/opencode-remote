# Where Brain plugins and Brain-wide settings load from

Type: grilling
Status: open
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
