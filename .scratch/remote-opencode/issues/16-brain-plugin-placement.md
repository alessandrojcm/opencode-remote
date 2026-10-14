# Where Brain plugins and Brain-wide settings load from

Type: grilling
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Loading Brain plugins outside the Config repos](15-brain-plugins-outside-config-repos.md). Its Answer gives two documented ways to load the Brain plugins (the shell hook, the Sandbox lifecycle, the Task plugin) and Brain-wide settings. Neither is perfect:

- **A. `~/.config/opencode/plugins/`, excluded from Git in the clone.** It reaches every Location and reloads live. But the files live inside the User's checkout, the User's global config can disable them, and settings would go in the User's own `opencode.json`.
- **B. A product-owned `/opencode.json`** that points at a product directory. It is outside the clone, and the User's Config repo can't disable or override it. But the source skips it at the Location `~/.config/opencode`, and an update needs an OpenCode restart.

Settle:

1. **Placement:** A, B, or a mix. For example, B for settings and most plugins, with a small A-style file for whatever must run at `~/.config/opencode`. Weigh what "Roll back config" and a fresh clone of a Config repo do to each.
2. **Brain-wide settings** such as `worktree.directory`: a default the User may override per Project, or a value the product enforces? Nothing documented can enforce one.
3. **Disabled Brain plugins:** a Project's config, or the User's config under A, can switch off the shell hook, and that Project's commands then run on the Brain. Accept this, since Project plugins already run on the Brain? Or detect it and report it, for example by having the lifecycle plugin check the plugin list per Location and the Control plane show a warning?
4. **The Control plane's RPC Location:** `~/.config/opencode` under A, `/projects` under B. Should it also keep that Location active, so the Task plugin always has an instance?

The answer may justify a short probe on the Brain, covering the UNVERIFIED items in [research/brain-plugins-outside-config-repos.md](../research/brain-plugins-outside-config-repos.md#tests-that-settle-the-unverified-items), before the choice is final.

## Comments

- 2026-10-13, from [Credentials and rebuild](04-credentials-and-rebuild.md#answer): new Brain plugins and a second Service to place.
  - **New Brain plugins:**
    - an MCP OAuth relay: RPC that passes `code` and `state` to OpenCode's loopback listener, holds a Sprite Task while a login is pending, and flags remote MCP servers missing `oauth.redirect_uri` or `oauth.callback_port`;
    - Secrets RPC, which sets, replaces and removes fnox values and pushes;
    - backup coordination, if the backup falls back to a daily copy.
  - **Litestream** runs as a second Sprite Service beside `opencode serve`, not as a plugin.
  - **The bootstrap script** installs all of these on every new Brain, so placement A or B has to survive a fresh build as well as "Roll back config".
