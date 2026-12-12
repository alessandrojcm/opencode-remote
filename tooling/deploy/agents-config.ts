import { configDirectory, home, quote, remote, type Command, type Settings } from "./bootstrap.ts";

// effect-boundary: operator-only Node provisioning entrypoint, outside the product runtime.

export const defaultAgentsRepository = "https://github.com/alessandrojcm/agents-config.git";

/** dotagents and the config's `{env:HOME}` references expect the checkout here. */
export const agentsDirectory = `${home}/.agents`;

/** `$XDG_CONFIG_HOME/opencode`, as `start-brain.sh` sets it. */
export const brainOpencodeDirectory = `${configDirectory}/opencode`;

/** The commit the last successful sync installed. */
export const agentsRevisionFile = `${configDirectory}/agents-config-revision`;

/** `$BRAIN_DIRECTORY/config-state`, which holds the Brain's sync lock. */
export const brainConfigState = "/srv/brain/config-state";

/** Entries of the Brain's config directory that the sync never links over. */
const brainOwned = ["opencode.json", "blueprints"];

export function agentsRepository(repository = defaultAgentsRepository): string {
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(repository))
    throw new Error("The agents-config repository must be a credential-free GitHub HTTPS URL");

  return repository;
}

/**
 * The Brain's machine-only `opencode.json`. It denies `browse` (Mac-only) with a policy because
 * `opencode.jsonc` outranks `opencode.json` in the same directory and MCP servers are replaced per
 * document, so a `disabled: true` here would lose. Policies are collected from every document.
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
 * Clones or fast-forwards `~/.agents`, installs it, then links it into the Brain's config directory
 * and records the commit. A failed install step restores the previous checkout (or removes a fresh
 * clone), and the links and record change only after every step succeeds.
 *
 * It repeats `bootstrap.sh`'s headless steps instead of running it, because `bootstrap.sh` links
 * the repo's `latest` mise tools into the global mise config and so into every shell on the Brain.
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
    `mkdir -p ${home}/.cache/remote-opencode ${brainConfig} ${home}/.config`,
    `exec 9>${home}/.cache/remote-opencode/agents-sync.lock`,
    "flock -n 9 || { echo 'Another agents-config sync is running' >&2; exit 1; }",
    // The Brain waits at startup while this exists. A killed sync leaves it behind and blocks
    // startup until someone removes it.
    `mkdir -p ${quote(state)}`,
    `sync_lock=${syncLock}`,
    `mkdir "$sync_lock" 2>/dev/null || { echo "$sync_lock exists: a Config repo sync holds it, or a killed one left it; not syncing" >&2; exit 1; }`,
    `trap 'rmdir "$sync_lock" 2>/dev/null || true' EXIT`,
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
    // dotagents rewrites the committed `agents.lock` on every install (unpinned skills move to
    // their upstream heads); discard that so it can't block the fast-forward.
    `  git -C ${repo} diff --quiet HEAD -- agents.lock 2>/dev/null || git -C ${repo} checkout --quiet HEAD -- agents.lock`,
    `  git -C ${repo} fetch --quiet origin`,
    `  git -C ${repo} remote set-head origin --auto >/dev/null`,
    "fi",
    `previous=$(git -C ${repo} rev-parse HEAD)`,
    // dotagents and the personal config's `{env:HOME}` paths both use ~/.config/opencode.
    "linked=",
    `if [ ! -L ${link} ]; then rmdir ${link} 2>/dev/null || true; linked=1; fi`,
    `ln -sfn ../.agents/opencode ${link}`,
    // `--keep` never discards local edits. A failed fresh clone goes, with the link it made.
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
export function syncAgentsConfig(command: Command, selected: Settings, repository: string) {
  const output = remote(command, selected, agentsSyncScript(repository));
  const revision = /^synced ([a-f0-9]{40,64})$/.exec(output.split("\n").at(-1) ?? "")?.[1];

  if (!revision) throw new Error("agents-config sync did not report its commit");

  return revision;
}

export type AgentsSync =
  | { readonly outcome: "synced"; readonly revision: string }
  | { readonly outcome: "failed"; readonly reason: string };

/** The deploy's sync: it reports a failure instead of throwing, so it can't fail a release. */
export function trySyncAgentsConfig(
  command: Command,
  selected: Settings,
  repository: string,
): AgentsSync {
  try {
    return { outcome: "synced", revision: syncAgentsConfig(command, selected, repository) };
  } catch (error) {
    return {
      outcome: "failed",
      reason: error instanceof Error ? error.message : "agents-config sync failed",
    };
  }
}

/** The default branch's head commit of `repository`, so a new upstream commit reruns the sync. */
export function agentsHead(command: Command, repository: string) {
  const head = /^([a-f0-9]{40,64})\s+HEAD$/m.exec(
    command("git", ["ls-remote", "--", repository, "HEAD"]),
  )?.[1];

  if (!head) throw new Error("Could not read the agents-config repository's head commit");

  return head;
}
