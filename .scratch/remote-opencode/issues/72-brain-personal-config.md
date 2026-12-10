# Give the dogfood Brain the User's personal OpenCode config

Type: task
Status: open
Blocked by: None
Spec: [§8](../spec.md#8-security-stack-and-releases)

## Outcome

The dogfood Brain's embedded OpenCode loads the User's public
[agents-config](https://github.com/alessandrojcm/agents-config) (skills, agents, commands,
instructions, plugins) as its user config, installed and kept up to date by the deploy, while
everything the Brain needs keeps working.

## Design

- **Where OpenCode looks.** `start-brain.sh` sets `XDG_CONFIG_HOME=~/.config/remote-opencode-dogfood`,
  so OpenCode's global config directory is `~/.config/remote-opencode-dogfood/opencode`. The Brain
  doesn't pass `config.directory`/`file` to `createRoutes`, so `OPENCODE_CONFIG_DIR` and
  `OPENCODE_CONFIG` are not honoured, and OpenCode has one global config directory (plus the
  `~/.agents` and `~/.claude` compatibility roots, which supply skills). The Brain itself writes
  `blueprints/` there and reads `fnox` Secrets from it; nothing it writes was present on the live
  Brain (the directory was empty).
- **Wiring.** The sync links each entry of `~/.agents/opencode` into that directory, never over a
  real file the Brain owns, and writes the Brain's own `opencode.json` beside them. It also links
  `~/.config/opencode` to `~/.agents/opencode` as `bootstrap.sh` does, because dotagents writes
  agents there and the personal config reads `{env:HOME}/.config/opencode/instructions/...`.
  Skills load from `~/.agents/skills` through OpenCode's `~/.agents` root.
- **Precedence.** In one directory `opencode.jsonc` (personal) outranks `opencode.json` (Brain),
  and MCP servers are replaced, not merged, per document, so a Brain `disabled: true` would lose.
  The Brain config therefore uses `experimental.policies` (`integration.use` deny). Policy
  statements are collected from every document and the lowest-priority authored one wins, so they
  hold over the personal and any Project config. Brain plugins are guarded (`guardOperations`), so
  config can't remove them either way.
- **Disabled.** Only `mcp:browse` (needs `~/.local/bin/browse` and Chrome on a Mac).
- **Personal plugins.** `astgrep`, `git-guardian` and `session-retro` load on the Brain.
  agents-config keeps them runtime-neutral (`node:sqlite`, `node:child_process`, `process.env`,
  explicit `.ts` relative imports), because the Mac's OpenCode runs plugins under its embedded Bun
  and the Brain under Node. A shared helper (`tools/project-process.ts`) runs `ast-grep` and the
  `git-guardian` repository probe through `@remote-opencode/sandbox` under Node, so a Project's
  commands run on its Sandbox; under Bun it runs them locally and never imports that (unowned npm)
  name. `session-retro` keeps its SQLite database in the Brain's own data directory. The plugin
  loader's "direct file or process APIs" warning for these three is expected. `setup-host.sh`
  links ast-grep 0.51.0 into `~/.local/bin` on both hosts, the directory the Sandbox transport and
  the Brain Service put on PATH.
- **Sync** (`tooling/dogfood/agents-config.ts`). On the Brain: clone or fetch and fast-forward
  `~/.agents` to `origin/HEAD`; `mise install` scoped to `~/.agents` (not linked into the global
  mise config), `dotagents install`, `bun install --frozen-lockfile` in `opencode/`; then the
  links, `opencode.json` and the record `~/.config/remote-opencode-dogfood/agents-config-revision`.
  A failed step resets the checkout (`git reset --keep`) and reruns `dotagents install`, or
  removes a fresh clone (and the `~/.config/opencode` link it made), so the previous synced
  config stays and no link dangles. It refuses a `~/.agents` that isn't
  that repository's checkout and a nonempty real `~/.config/opencode`. `flock` serializes syncs.
  It holds the Brain's out-of-band `config-state/sync.lock` throughout (refusing while it exists),
  so a Brain restarting meanwhile waits before its startup sync touches Git. The links make the Brain's config
  directory nonempty, so attaching a separate OpenCode Config repo there is refused.
- **`bootstrap.sh` is not run.** It is headless, but it links `mise.toml` (`latest` node, bun, uv,
  ast-grep) into `~/.config/mise/conf.d`, changing every shell's tools on the Brain, and falls back
  to `curl https://mise.run | sh`. The steps are reproduced instead; the tools come from that
  `mise.toml`, so `setup-host.sh` needs no change.
- **Deploys.** `deploy` and `apply` sync before activating the release, so the restarted Brain's
  own startup pull of `~/.agents` can't race it. A failure warns (a `::warning::` in CI) and never
  fails or rolls back the deploy: a personal-config problem shouldn't block product releases, and
  the Brain keeps its previous config. `dogfood.ts agents-sync` (`pnpm run dogfood:agents-sync`)
  resyncs alone and fails loudly; it takes the deploy's inputs (`DOGFOOD_OWNER`,
  `SPRITES_DEPLOY_TOKEN_FILE`), so CI can run it too.
- **No secrets.** The repository is public and fetched anonymously; nothing secret is written.
  Provider logins remain the explicit `auth export`/`auth import` transfer.

## Limits

- The Brain's `brain.config` startup sync pulls `~/.agents` (its skills Config repo) at every boot,
  so a restart can move the checkout past the recorded commit without `dotagents install`; the
  next sync catches up.
- The personal `model`/`small_model` and four personal agents use `claude-agent/opus`. That
  provider (built into `@opencode/core`) needs the optional `@anthropic-ai/claude-agent-sdk` peer
  and a local Claude Code login; the Brain has neither, so these selections can't run there. Left
  unchanged for the User to decide (for example a Brain `model` override in its `opencode.json`).
- This repository's own `.opencode/plugins/git-guardian.ts` is removed: it shared the plugin ID
  `git-guardian` with the personal plugin, so whichever loaded second failed (`Duplicate plugin
  ID`), on the Mac as on the Brain. The personal plugin enforces GitButler in both places; a
  contributor without agents-config no longer gets the guard, and the repo copy's linked-worktree
  exemption is gone.

## agents-config changes

[agents-config#2](https://github.com/alessandrojcm/agents-config/pull/2): anchors `.gitignore`'s
`agents/` as `/agents/` and commits `subagents/agents/*.md` (a fresh clone now passes
`dotagents install`), and makes the three local plugins runtime-neutral as above. The `latest`
tools in its `mise.toml` stay unpinned.

## Acceptance

- [x] Sync, resync, failure restore, first-clone cleanup and refusals run the real script against
  a local upstream (`tooling/test/agents-config.test.ts`).
- [x] The built Brain, booted on a synced fixture, lists the personal agent, command and skill,
  no `browse`, the fixture's runtime-neutral personal plugins and its four Brain plugins active,
  and offers the personal `report_issue` tool to the model.
- [x] `mise exec -- pnpm run verify` passes; `tsc -p tooling/tsconfig.json` passes.
- [x] Live on `brain-dogfood` (see Comments).
- [x] agents-config commits `subagents/`, and a real sync succeeds with every personal plugin
  loaded on the Brain.

## References

[67](67-dogfood-on-sprites-2.md), [69](69-idle-sleep.md), [70](70-ci-dogfood-deploys.md),
[dogfood README](../../../tooling/dogfood/README.md#personal-opencode-config-agents-config),
[Brain config repos](../../../brain/README.md#config-repos).

## Comments

- 2026-12-10: Live on `brain-dogfood` (Sprites 2), from a build copy of this branch.
  - `pnpm run dogfood:deploy` twice: full `verify` (71 files, 668 tests), the fs agent gate
    (0.3.1 published) and `dogfood:verify` passed; runtime `a23ae5ee…` active. Both times the sync
    failed at `dotagents install` (`Local source not found: /home/sprite/.agents/subagents`, the
    agents-config `.gitignore` bug above), printed the warning and did not fail the deploy. The
    first failure removed its fresh clone; the second (on an existing checkout) restored it.
  - `pnpm run dogfood:agents-sync` failed loudly (exit 1) for the same reason.
  - **One-off diagnostic, not the shipped behaviour:** to check the wiring, the generated sync
    script was run once with `dotagents install || echo DOTAGENTS_FAILED`. It synced
    `7723e236…`, and the record, links and `opencode.json` it left are now the Brain's
    "previous synced config". Through the Brain API (`/projects/remote-opencode`): personal
    agents (`browser`, `docs`, `indexer`, `structural-indexer`), seven personal commands, 76
    skills, `report-issue.md` readable through `~/.config/opencode`; no `browse` MCP server; no
    personal plugin loaded or failed; `brain.task`, `brain.config`, `brain.lifecycle`,
    `brain.secrets`, and the Project's `entire` and own `git-guardian` active. Before the
    `git-guardian` denial was added, the personal copy showed `failed` (Node `ERR_MODULE_NOT_FOUND`
    reproduced locally for an extensionless relative `.ts` import).
  - Providers: only `opencode` is listed; `claude-agent` is absent, so `claude-agent/opus` (title
    agent and the personal subagents) cannot run on the Brain.
  - Idle: about four minutes after the last call, the Sprites API reported both `brain-dogfood` and
    `sbx-dogfood` `warm` (asleep), as in ticket 69.
- 2026-12-10 (later): agents-config#2 merged (`2ac1c5a0…`): agent sources committed, plugins
  runtime-neutral, Project commands through `@remote-opencode/sandbox`.
  - ast-grep 0.51.0 linked into `~/.local/bin` on both Sprites by running `setup-host.sh`'s two
    new lines once (deploys don't rerun host setup; the next `apply` does the same).
  - `pnpm run dogfood:agents-sync` (no failure allowance) synced `2ac1c5a0…`. Through the Brain
    API (`/projects/remote-opencode`): `astgrep`, `git-guardian`, `session-retro` active from the
    personal config; the four Brain plugins and the Project's `entire` active; personal agents,
    commands and 76 skills listed; no `browse`. The Project's own `git-guardian` failed with
    `Duplicate plugin ID` (as it already did on the Mac), so this branch removes it; the Sandbox
    checkout keeps it until it moves past this branch.
  - One turn through a temporary fake provider added to the Brain's `opencode.json` (restored, and
    the session deleted, afterwards): `report_issue` offered as a direct tool; Code Mode `search`
    listed the six `astgrep_*` tools; `astgrep_pattern` matched `tooling/dogfood/bootstrap.ts` in
    the Project, a file only the Sandbox has, and `astgrep_test_pattern` matched a stdin snippet.
  - `pnpm run dogfood:verify` passed. About two minutes after the last call both Sprites reported
    `warm` (asleep).
- 2026-12-10 (follow-up, PR #48, stacked on this ticket's PR #45): the User
  dropped Config recovery ("Roll back config", [spec §5](../spec.md#5-customizations-secrets-and-recovery)).
  Recovery from a bad agents-config push is now revert-and-resync (`dogfood:agents-sync`). That
  removes the checkpoint's refusal of the linked config directory (Entire trail 58, Medium) and
  this sync's recovery-pin check; the lock it held is kept, renamed `config-state/sync.lock`,
  because the Brain still pulls `~/.agents` at startup and must not race the sync. The
  `~/.config/opencode` link is now made only once the checkout exists, and a failed first sync
  removes it with the clone (trail 58, Low).
