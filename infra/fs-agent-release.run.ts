import * as Alchemy from "alchemy";
import { cwd } from "node:process";
import { Action } from "alchemy/Action";
import { Stage } from "alchemy/Stage";
import { localState } from "alchemy/State";
import { Effect, Layer, Schema } from "effect";
import { packFsAgent, publishFsAgent, type FsAgentArtifact } from "../tooling/fs-agent-release.ts";

export class FsAgentPublicationError extends Schema.TaggedError<FsAgentPublicationError>()(
  "FsAgentPublicationError",
  { message: Schema.String },
) {}

function publicationErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export const PublishFsAgent = Action(
  "PublishFsAgent",
  Effect.fn("PublishFsAgent")((artifact: FsAgentArtifact) =>
    Effect.tryPromise({
      try: () => publishFsAgent(artifact),
      catch: (cause) => new FsAgentPublicationError({ message: publicationErrorMessage(cause) }),
    }),
  ),
);

/** Independent from the Cloudflare stack: publishing never deploys or destroys the gateway. */
export default Alchemy.Stack(
  "RemoteOpenCodeFsAgent",
  { providers: Layer.empty, state: localState() },
  Effect.gen(function* () {
    const stage = yield* Stage;

    if (stage !== "production")
      return yield* Effect.die(new Error("The fs agent release stack is production-only"));

    const artifact = yield* Effect.promise(() => packFsAgent(cwd()));
    const published = yield* PublishFsAgent(artifact);

    return { published };
  }),
);
