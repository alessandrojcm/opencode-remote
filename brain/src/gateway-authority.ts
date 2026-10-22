import path from "node:path";
import { Session } from "@opencode/core/session";
import { Global } from "@opencode/util/global";
import { isCanonicalDirectory, type BrainGatewayAuthorizeInput } from "@remote-opencode/contracts";
import { Effect, Option, Schema } from "effect";
import { Seams } from "./seams.ts";

const contains = (root: string, target: string) => {
  const prefix = path.posix.resolve(root);

  return target === prefix || target.startsWith(`${prefix}/`);
};

/** Brain-owned directories a Project relay must never select, learned worktrees excepted. */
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
 * The Brain's half of gateway authorization (`brain.gateway/authorize`): the directory is
 * canonical (the predicate the Worker applies too), not Brain-owned, routed to a Sandbox now
 * and, for a Session operation, that Session's exact authoritative Location.
 */
export const authorizeProject = Effect.fn("Brain.authorizeProject")(function* (
  brainDirectory: string,
  { directory, sessionID }: BrainGatewayAuthorizeInput,
) {
  if (!isCanonicalDirectory(directory) || brainOwned(brainDirectory, directory)) return false;

  if (sessionID !== undefined) {
    const decodedID = Schema.decodeUnknownOption(Session.SessionSchema.ID)(sessionID);

    if (Option.isNone(decodedID)) return false;
    const sessions = yield* Session.Service;
    const info = yield* sessions.get(decodedID.value).pipe(Effect.option);

    if (Option.isNone(info) || info.value.location.directory !== directory) return false;
  }

  const seams = yield* Seams;

  return (yield* seams.router.sandboxFor(directory)) !== undefined;
});
