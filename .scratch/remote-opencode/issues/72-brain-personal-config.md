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
- **Disabled.** `mcp:browse` (needs `~/.local/bin/browse` and Chrome on a Mac), and the personal
  plugins `astgrep` and `session-retro` (Bun APIs: `Bun.spawn`, `bun:sqlite`, `Bun.env`) and
  `git-guardian` (an extensionless `./policy` import, which Node's ESM resolver refuses; this
  repo's own `.opencode/plugins/git-guardian.ts` still loads). The plugin denials name the
  personal copies' paths.
- **Sync** (`tooling/dogfood/agents-config.ts`). On the Brain: clone or fetch and fast-forward
  `~/.agents` to `origin/HEAD`; `mise install` scoped to `~/.agents` (not linked into the global
  mise config), `dotagents install`, `bun install --frozen-lockfile` in `opencode/`; then the
  links, `opencode.json` and the record `~/.config/remote-opencode-dogfood/agents-config-revision`.
  A failed step resets the checkout (`git reset --keep`) and reruns `dotagents install`, or
  removes a fresh clone, so the previous synced config stays. It refuses a `~/.agents` that isn't
  that repository's checkout and a nonempty real `~/.config/opencode`. `flock` serializes syncs.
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
- The personal `report-issue.md` instruction tells the model to call `report_issue`, a tool from
  the disabled `session-retro` plugin.

## Needed in agents-config (not changed here)

- **Blocking:** `.gitignore`'s `agents/` also matches `subagents/agents/`, so the agent sources were
  never committed and `dotagents install` fails on every fresh clone (`Local source not found:
  ~/.agents/subagents`). Anchor it as `/agents/` and commit `subagents/agents/*.md`. Until then
  every real sync fails and the Brain keeps its previous config.
- `plugins/git-guardian/index.ts`: import `./policy.ts` so it loads on Node (then its denial can be
  dropped).
- Optional: make `session-retro`/`astgrep` runtime-neutral, and pin `latest` tools in `mise.toml`.

## Acceptance

- [x] Sync, resync, failure restore, first-clone cleanup and refusals run the real script against
  a local upstream (`tooling/test/agents-config.test.ts`).
- [x] The built Brain, booted on a synced fixture, lists the personal agent, command and skill,
  no `browse`, no personal local plugin, and its four Brain plugins active.
- [x] `mise exec -- pnpm run verify` passes; `tsc -p tooling/tsconfig.json` passes.
- [x] Live on `brain-dogfood` (see Comments).
- [ ] agents-config commits `subagents/`, and a real sync succeeds.

## References

[67](67-dogfood-on-sprites-2.md), [69](69-idle-sleep.md), [70](70-ci-dogfood-deploys.md),
[dogfood README](../../../tooling/dogfood/README.md#personal-opencode-config-agents-config),
[Brain config repos](../../../brain/README.md#config-repos-and-recovery).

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
