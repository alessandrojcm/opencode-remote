import {
  configDirectory,
  home,
  quote,
  remote,
  requireOwnedBrain,
  type Command,
  type Settings,
  type State,
} from "./bootstrap.ts";

// effect-boundary: operator-only Node provisioning entrypoint, outside the product runtime.

/** The User's personal OpenCode configuration, a public repository (ticket 72). */
export const defaultAgentsRepository = "https://github.com/alessandrojcm/agents-config.git";

/** Its checkout: `dotagents` and the config's own `{env:HOME}` references expect this path. */
export const agentsDirectory = `${home}/.agents`;

/** The Brain's OpenCode global config directory (`$XDG_CONFIG_HOME/opencode` in `start-brain.sh`). */
export const brainOpencodeDirectory = `${configDirectory}/opencode`;

/** The commit the last successful sync installed. */
export const agentsRevisionFile = `${configDirectory}/agents-config-revision`;

/**
 * The Brain's Config repo state (`$BRAIN_DIRECTORY/config-state`, `BRAIN_DIRECTORY=/srv/brain` in
 * `start-brain.sh`), where the out-of-band sync lock lives (brain/README.md, "Config repos").
 */
export const brainConfigState = "/srv/brain/config-state";

/**
 * Entries of the Brain's config directory the sync never links over: the Brain's own machine-only
 * config, and what the Brain itself writes there (Blueprints).
 */
const brainOwned = ["opencode.json", "blueprints"];

export function agentsRepository(environment: NodeJS.ProcessEnv): string {
  const repository = environment.DOGFOOD_AGENTS_REPOSITORY ?? defaultAgentsRepository;

  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(repository))
    throw new Error("The agents-config repository must be a credential-free GitHub HTTPS URL");

  return repository;
}

/**
 * The Brain's machine-only OpenCode config, the counterpart of the Mac's gitignored
 * `opencode.json`. A policy, not an override: OpenCode replaces an MCP server per document rather
 * than merging it, and `opencode.jsonc` outranks `opencode.json` in one directory, so a
 * `disabled` entry here would lose to the personal definition. Policy statements are collected
 * from every document and the lowest-priority authored one wins, so this holds whatever the
 * personal or a Project config says.
 *
 * `browse` needs `~/.local/bin/browse` and Chrome on a Mac. The personal plugins load on the
 * Brain's Node (agents-config keeps them runtime-neutral), and run their Project commands on the
 * Sandbox through `@remote-opencode/sandbox`.
 */
export function brainOpencodeConfig() {
  return {
    $schema: "https://opencode.ai/config.json",
    experimental: {
      policies: [{ action: "integration.use", resource: "mcp:browse", effect: "deny" }],
    },
  };
}

/**
 * Clones (first time) or fast-forwards the agents-config checkout to its default branch, runs the
 * headless part of its `bootstrap.sh` (mise tools, `dotagents install`, `bun install`), then wires
 * it into the Brain's config directory and records the commit. Any failure before the wiring
 * restores the previous checkout (or removes a fresh clone), so the Brain keeps the previous
 * synced config; the links and the record change only after every step succeeded.
 *
 * `~/.agents` and the Brain's config directory are also the Brain's Config repos. The sync holds
 * Config recovery's own lock (`config-state/recovery.lock`), so it never runs beside a recovery and
 * a Brain that restarts meanwhile waits before its startup sync touches Git. It refuses while
 * recovery has pinned either repo: only the User's explicit Sync resumes updates after a recovery.
 *
 * `bootstrap.sh` itself is not run: it links the repo's `mise.toml` (with `latest` tools) into the
 * global mise config, which every shell on the Brain would then pick up, and installs mise with
 * `curl | sh` when missing. The steps here keep its order and scope the tools to the checkout.
 */
export function agentsSyncScript(repository: string, state = brainConfigState) {
  const repo = quote(agentsDirectory);
  const brainConfig = quote(brainOpencodeDirectory);
  const brainConfigJson = `${JSON.stringify(brainOpencodeConfig(), null, 2)}\n`;
  const syncLock = quote(`${state}/sync.lock`);
  const link = `${home}/.config/opencode`;

  return [
    "set -Eeuo pipefail",
    `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
    `mkdir -p ${home}/.cache/remote-opencode-dogfood ${brainConfig} ${home}/.config`,
    `exec 9>${home}/.cache/remote-opencode-dogfood/agents-sync.lock`,
    "flock -n 9 || { echo 'Another agents-config sync is running' >&2; exit 1; }",
    // The Brain waits at startup while this exists (`mkdir` is atomic). A stale one, from a sync
    // that was killed, blocks Brain startup until an operator removes it.
    `mkdir -p ${quote(state)}`,
    `sync_lock=${syncLock}`,
    `mkdir "$sync_lock" 2>/dev/null || { echo "$sync_lock exists: a Config repo sync holds it, or a killed one left it; not syncing" >&2; exit 1; }`,
    `trap 'rmdir "$sync_lock" 2>/dev/null || true' EXIT`,
    // Checked before anything changes; the link itself is made once a checkout exists.
    `if [ -d ${link} ] && [ ! -L ${link} ] && [ -n "$(ls -A ${link})" ]; then`,
    "  echo '~/.config/opencode is a nonempty directory; not syncing' >&2; exit 1",
    "fi",
    "created=",
    `if [ ! -e ${repo} ]; then`,
    `  git clone --quiet -- ${quote(repository)} ${repo}`,
    "  created=1",
    "else",
    `  [ -d ${repo}/.git ] || { echo '~/.agents exists but is not a Git checkout; not syncing' >&2; exit 1; }`,
    `  [ "$(git -C ${repo} remote get-url origin)" = ${quote(repository)} ] || { echo '~/.agents tracks another repository; not syncing' >&2; exit 1; }`,
    // dotagents re-resolves skills without a pinned ref to their upstream heads on every install
    // and rewrites the committed `agents.lock`; that rewrite is its output, not a local edit, so
    // it never blocks the fast-forward. Every other local change still does.
    `  git -C ${repo} diff --quiet HEAD -- agents.lock 2>/dev/null || git -C ${repo} checkout --quiet HEAD -- agents.lock`,
    `  git -C ${repo} fetch --quiet origin`,
    `  git -C ${repo} remote set-head origin --auto >/dev/null`,
    "fi",
    `previous=$(git -C ${repo} rev-parse HEAD)`,
    // dotagents writes the agents into ~/.config/opencode, and the personal config reads
    // `{env:HOME}/.config/opencode/...`: both need the link `bootstrap.sh` makes. Made only now
    // that `~/.agents/opencode` exists, replacing an empty directory.
    "linked=",
    `if [ ! -L ${link} ]; then rmdir ${link} 2>/dev/null || true; linked=1; fi`,
    `ln -sfn ../.agents/opencode ${link}`,
    // A failed step puts the previous checkout and its generated files back (`--keep` never
    // discards local edits); a fresh clone that failed is removed again, with the link this sync
    // made, so it never dangles.
    "restore() {",
    `  if [ -n "$created" ]; then rm -rf ${repo}; if [ -n "$linked" ]; then rm -f ${link}; fi; return; fi`,
    `  git -C ${repo} reset --quiet --keep "$previous" || true`,
    `  (cd ${repo} && mise exec -- dotagents install) >/dev/null 2>&1 || true`,
    "}",
    "trap 'status=$?; trap - ERR; restore; exit $status' ERR",
    `git -C ${repo} merge --ff-only --quiet refs/remotes/origin/HEAD`,
    `cd ${repo}`,
    "mise trust --quiet mise.toml",
    "mise install --yes",
    "mise exec -- dotagents install",
    // Not a subshell: it would inherit the ERR trap and restore twice.
    "cd opencode",
    "mise exec -- bun install --frozen-lockfile",
    "cd ..",
    "trap - ERR",
    // Link each personal entry beside what the Brain owns; drop links to entries that are gone.
    `for entry in ${repo}/opencode/*; do`,
    '  name=$(basename "$entry")',
    `  case "$name" in ${brainOwned.join("|")}) continue ;; esac`,
    `  target=${brainConfig}/"$name"`,
    '  if [ -e "$target" ] && [ ! -L "$target" ]; then echo "Keeping the Brain\'s own $name" >&2; continue; fi',
    '  ln -sfn "$entry" "$target"',
    "done",
    `for link in ${brainConfig}/*; do`,
    `  if [ -L "$link" ] && [ ! -e "$link" ]; then case "$(readlink "$link")" in ${repo}/opencode/*) rm "$link" ;; esac; fi`,
    "done",
    `printf '%s' ${quote(brainConfigJson)} > ${brainConfig}/opencode.json.next`,
    `mv -f ${brainConfig}/opencode.json.next ${brainConfig}/opencode.json`,
    `revision=$(git -C ${repo} rev-parse HEAD)`,
    `printf '%s\\n' "$revision" > ${quote(agentsRevisionFile)}.next`,
    `mv -f ${quote(agentsRevisionFile)}.next ${quote(agentsRevisionFile)}`,
    'echo "synced $revision"',
  ].join("\n");
}

/** Syncs the Brain's agents-config checkout; returns the commit it installed. */
export function syncAgentsConfig(
  command: Command,
  selected: Settings,
  state: State,
  repository: string,
) {
  requireOwnedBrain(command, selected, state, "sync agents-config on");
  const output = remote(command, selected, selected.brain, agentsSyncScript(repository));
  const revision = /^synced ([a-f0-9]{40,64})$/.exec(output.split("\n").at(-1) ?? "")?.[1];

  if (!revision) throw new Error("agents-config sync did not report its commit");

  return revision;
}

export type AgentsSync =
  | { readonly outcome: "synced"; readonly revision: string }
  | { readonly outcome: "failed"; readonly reason: string };

/**
 * The deploy's sync: a failure is reported, never thrown, so it cannot fail or roll back a Brain
 * release. The Brain keeps the previously synced config.
 */
export function trySyncAgentsConfig(
  command: Command,
  selected: Settings,
  state: State,
  repository: string,
): AgentsSync {
  try {
    return { outcome: "synced", revision: syncAgentsConfig(command, selected, state, repository) };
  } catch (error) {
    return {
      outcome: "failed",
      reason: error instanceof Error ? error.message : "agents-config sync failed",
    };
  }
}
