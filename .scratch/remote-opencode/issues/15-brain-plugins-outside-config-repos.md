# Loading Brain plugins outside the Config repos

Type: research
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Config repo for Customizations and Blueprints](13-config-repo.md), round 2 Q2. The User's OpenCode config repo is cloned into `~/.config/opencode` and belongs to the User. The **Brain plugins** (see `CONTEXT.md`: the shell hook, the Sandbox lifecycle, the Task plugin) ship with the product and must load without living in, or being listed in, that repo. Using documented OpenCode V2 interfaces only (the map's hard constraint), how?

Each Brain plugin has to:

- **Shell hook:** apply to every Location on the Brain, including Sessions whose directory is in `~/.config/opencode` or `~/.agents`, as well as every Project under `/projects`.
- **Sandbox lifecycle:** expose plugin RPC that the Control plane can call before any Project exists, for example to create the first one. How is plugin RPC scoped to a Location, and which Location would the Control plane call?
- **Task plugin:** see every turn in every Session.

The same question applies to Brain-wide settings the User's config shouldn't have to carry, such as `worktree.directory` for worktrees inside the mount ([Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md)).

Candidates to check, each against the three needs above:

1. `/projects/.opencode/` (plugins and `opencode.json`), picked up by the documented walk from a Location up to `/`. It reaches only Locations under `/projects`, and project-level config overrides global config.
2. Files in `~/.config/opencode/plugins/`, kept out of the User's Git history by the clone's `.git/info/exclude`.
3. A package plugin (npm or Git spec) installed with `opencode plugin add`. Where does OpenCode record it, and does that edit the User's `opencode.json`?
4. Any other documented global source: a second config directory, a system-wide or managed config, or `cli.json` (documented as CLI-only).

Also record how each candidate gets a new release of the Brain plugins onto the Brain, and whether the update reloads them live or needs a restart.

Cite primary sources: the OpenCode V2 docs (`services/www/src/docs/content/`) and source in the `opencode` project reference. Reject anything that depends on undocumented behaviour, such as the `OPENCODE_CONFIG_DIR` environment variable (`packages/util/src/global.ts:79`, not in the docs).

## Comments

## Answer

Resolved 2026-10-13 by a `/research` subagent. Findings, with every citation, are in [research/brain-plugins-outside-config-repos.md](../research/brain-plugins-outside-config-repos.md) (OpenCode V2 at `46172108`). The agent rechecked the claims that would change scope against source and docs: the skip in `config/discovery.ts:33-36`, the "Control" section of `plugins.mdx`, the unfiltered `event.subscribe` in `plugin/host.ts:255-264`, and the walk to `/` in `util/src/fs-util.ts` (no `stop`).

1. **No documented source is both outside the Config repo and impossible for config to switch off.** Plugin arrays merge in order, and a later `-id`, `-prefix.*` or `-*` disables any plugin except OpenCode's two policy built-ins.
2. **Two documented candidates remain. The others reach too few Locations:**
   - **A. `~/.config/opencode/plugins/`, kept out of the clone's history with `.git/info/exclude`.** It reaches every Location, including `~/.config/opencode` itself, and edits reload live (documented). But the files sit inside the User's checkout, so a `git clean -x` or a fresh clone removes them. The User's global config, or any Project's config, can disable them. Brain-wide settings would have to go in the User's own `opencode.json`.
   - **B. A product-owned `/opencode.json`** that lists plugins in a product directory such as `/opt/brain/plugins/` and sets Brain-wide settings such as `worktree.directory`. It is physically outside the clone and is found by the documented walk to `/`. As a direct file it ranks above `~/.config/opencode/opencode.json`, so the User's Config repo can neither disable its plugins nor override its settings; only a Project's config can. Two costs. First, the source skips the upward walk when the Location is exactly `~/.config/opencode` (the docs don't mention this), so Sessions there get no shell hook. Their commands already run on the Brain, so they lose only the refusal of commands aimed at a Project. A Task plugin instance at another active Location still sees their turns. If no other Location is active, nothing holds the Task, so the Control plane would have to keep one active, for example `/projects`. Second, reloading a plugin path outside the config roots is undocumented, so a Brain-plugin release needs an OpenCode restart.
   - `/projects/.opencode/` alone misses the Config-repo Locations. `opencode plugin add` writes into the User's global `opencode.json`. `cli.json` configures clients only. `OPENCODE_CONFIG_DIR` is undocumented.
3. **Plugin RPC:** `POST /api/rpc/{rpcID}/{method}` with `{ "input": … }`. The Location comes from `location[directory]`, then `x-opencode-directory`, then the server's working directory. Registrations belong to each Location. Under A, the Control plane would call it at `~/.config/opencode`; under B, at `/projects`. Both directories exist before any Project does.
4. **Task plugin:** each active Location gets its own plugin instance, and every instance's `event.subscribe()` sees events from all Locations. The POC's `sprite-task.ts` already elects a leader across instances that share module state, so nothing new is needed there.
5. **Project config can disable Brain plugins under either candidate.** A cloned repository's `.opencode/opencode.json` with `"plugins": ["-*"]` would turn off the shell hook for that Project, and its commands would then run on the Brain over the mount. This isn't a new exposure: a Project's `.opencode/plugins/` already runs code in the Brain's OpenCode process.

UNVERIFIED and still to test on the Brain: RPC at the chosen control Location before any Project exists, the shell hook firing at each kind of Location, how events fan out across instances, and the root-config skip at runtime. The findings file lists the tests.

Handed on:

- [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md): new grilling ticket to choose between A and B (or a mix), and to decide whether settings such as `worktree.directory` are defaults or enforced.
- [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md): a comment covering the shell hook's disableability and the `~/.config/opencode` Location.
