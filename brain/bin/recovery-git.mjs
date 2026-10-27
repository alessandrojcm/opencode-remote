// Git-only recovery primitive. The eventual entrypoint must authenticate the caller, validate
// the verified checkpoint and restart the Brain; this module does none of those things.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

const oid = /^[a-f0-9]{40,64}$/;

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();

/** Read-only preflight, called before stopping the Service and again immediately before mutation. */
export function preflightRepositories(repositories) {
  if (!Array.isArray(repositories) || repositories.length === 0) throw new Error("No targets");
  const roots = new Set();

  const plans = repositories.map(({ directory, revision }) => {
    if (!oid.test(revision)) throw new Error("Invalid target");
    const root = git(directory, "rev-parse", "--show-toplevel");

    if (root !== realpathSync(directory) || roots.has(root))
      throw new Error("Invalid repository root");
    roots.add(root);
    const head = git(root, "rev-parse", "--verify", "HEAD^{commit}");
    const target = git(root, "rev-parse", "--verify", `${revision}^{commit}`);
    const current = git(root, "branch", "--show-current");

    const upstream = current
      ? git(root, "for-each-ref", "--format=%(upstream:short)", `refs/heads/${current}`)
      : "";

    if (target !== revision) throw new Error("Target is not an exact commit");

    if (git(root, "diff", "--name-only", "--diff-filter=U")) throw new Error("Unmerged files");

    // Stash does not capture submodule worktrees; refuse rather than imply they are rescued.
    if (
      /^160000 /m.test(git(root, "ls-files", "--stage")) ||
      /^160000 /m.test(git(root, "ls-tree", "-r", target))
    )
      throw new Error("Submodules require manual recovery");

    for (const state of [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
    ]) {
      if (existsSync(path.resolve(root, git(root, "rev-parse", "--git-path", state))))
        throw new Error("Git operation in progress");
    }

    return { root, head, target, upstream };
  });

  return plans;
}

/** Preserve HEAD and the index/worktree/untracked stash under named refs. */
export function restoreRepositories(repositories) {
  const plans = preflightRepositories(repositories);

  const id = randomUUID();
  const rescues = [];

  for (const { root, head, target, upstream } of plans) {
    const branch = `recovery-rescue-${id}`;
    git(root, "branch", branch, head);
    const before = git(root, "stash", "list", "--format=%H", "-1");
    git(root, "stash", "push", "--include-untracked", "-m", `brain recovery ${id}`);
    const after = git(root, "stash", "list", "--format=%H", "-1");
    const stash = after !== before ? after : undefined;

    if (stash) git(root, "update-ref", `refs/brain-recovery/${id}`, stash);
    rescues.push({ root, branch, stash });
    const active = `recovery-active-${id}`;
    git(root, "checkout", "--no-overwrite-ignore", "-b", active, target);

    if (upstream) git(root, "branch", `--set-upstream-to=${upstream}`, active);
  }

  return rescues;
}
