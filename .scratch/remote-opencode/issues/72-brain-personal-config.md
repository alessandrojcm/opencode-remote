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

`tooling/dogfood/agents-config.ts` does the sync; the
[dogfood README](../../../tooling/dogfood/README.md#personal-opencode-config-agents-config) lists
its steps.

- OpenCode has a single global config directory on the Brain:
  `~/.config/remote-opencode-dogfood/opencode`, from the `XDG_CONFIG_HOME` that `start-brain.sh`
  sets. The Brain doesn't pass `config.directory` or `file` to `createRoutes`, so
  `OPENCODE_CONFIG_DIR` and `OPENCODE_CONFIG` are ignored. Skills come separately, from
  `~/.agents/skills` through OpenCode's `~/.agents` root. The sync links the personal entries into
  that directory next to the Brain's own `blueprints/` and `opencode.json`.
- The Brain's `opencode.json` turns off only `mcp:browse`, with a policy rather than
  `disabled: true` (the reason is in `brainOpencodeConfig`). Brain plugins are guarded
  (`guardOperations`), so the personal config can't remove them.
- `astgrep`, `git-guardian` and `session-retro` load on the Brain. agents-config keeps them
  runtime-neutral, because the Mac runs plugins under Bun and the Brain under Node. Under Node,
  `tools/project-process.ts` runs their Project commands on the Sandbox through
  `@remote-opencode/sandbox`; under Bun it runs them locally and never imports that package.
- `bootstrap.sh` isn't run, because it changes every shell's mise tools. The sync repeats its
  headless steps instead.
- `deploy` and `apply` sync before activation, so the restarted Brain's startup pull can't race
  them. A sync failure only warns, because a personal-config problem shouldn't block a product
  release. `dogfood:agents-sync` resyncs alone and fails loudly.
- No secrets are involved: the repository is public and fetched anonymously. Provider logins still
  go through the explicit `auth export`/`auth import` transfer.

## Limits

- The Brain's `brain.config` startup sync pulls `~/.agents` (its skills Config repo) at every boot,
  so a restart can move the checkout past the recorded commit without `dotagents install`; the
  next sync catches up.
- The personal `model`/`small_model` and four personal agents use `claude-agent/opus`. That
  provider (built into `@opencode/core`) needs the optional `@anthropic-ai/claude-agent-sdk` peer
  and a local Claude Code login; the Brain has neither, so these selections can't run there. Left
  unchanged for the User to decide (for example a Brain `model` override in its `opencode.json`).
  Update 2026-12-15: `brain` now depends on `@anthropic-ai/claude-agent-sdk@0.3.301` (the peer
  `@opencode/core@2.5.0` pins), so a production install resolves it; a Claude Code login on the
  Brain itself is still required before `claude-agent/opus` can run there.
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
