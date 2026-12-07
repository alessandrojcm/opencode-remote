import path from "node:path";
import { Global } from "@opencode/util/global";
import { isCanonicalDirectory } from "@remote-opencode/contracts";
import { Effect } from "effect";
import { Seams } from "./seams.ts";

const contains = (root: string, target: string) => {
  const prefix = path.posix.resolve(root);

  return target === prefix || target.startsWith(`${prefix}/`);
};

/** Brain-owned directories a Project operation must never select, learned worktrees excepted. */
const brainOwned = (brainDirectory: string, directory: string) => {
  const dataDirectory = path.posix.resolve(Global.Path.data);
  const worktreeDirectory = path.posix.join(dataDirectory, "worktree");
  const learnedWorktree = contains(worktreeDirectory, directory) && directory !== worktreeDirectory;

  return (
    [
      brainDirectory,
      Global.Path.config,
      Global.Path.state,
      Global.Path.cache,
      Global.Path.tmp,
    ].some((root) => contains(root, directory)) ||
    contains(path.posix.join(dataDirectory, "snapshot"), directory) ||
    (contains(dataDirectory, directory) && !learnedWorktree)
  );
};

/**
 * Whether an explicitly named directory is a Project: canonical, not Brain-owned and routed to a
 * Sandbox now. Project-scoped Brain RPCs (Project Secrets) check this before touching it.
 */
export const authorizeProject = Effect.fn("Brain.authorizeProject")(function* (
  brainDirectory: string,
  directory: string,
) {
  if (!isCanonicalDirectory(directory) || brainOwned(brainDirectory, directory)) return false;
  const seams = yield* Seams;

  return (yield* seams.router.sandboxFor(directory)) !== undefined;
});
