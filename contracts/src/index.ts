import { Schema } from "effect";

export { Rpc, ProjectArgument, brainDirectory } from "./rpc.ts";

export { isCanonicalDirectory, privateSpriteOrigin, safePathCharacters } from "./boundary.ts";

export { BrainTaskRpc, HoldInfo, HoldOwner } from "./brain-task.ts";

export {
  BrainConfigRpc,
  ConfigRepoKind,
  ConfigRepoStatus,
  ConfigRevisions,
  ConfigCheckpoint,
  ConfigCandidate,
} from "./brain-config.ts";

export { BrainSecretsRpc, SecretName } from "./brain-secrets.ts";

export { SandboxNetwork } from "./sandbox-network.ts";

export { BaseImage, BASE_IMAGE_REF, isBaseImageRef, type BaseImagePin } from "./base-image.ts";

export {
  BlueprintSummary,
  BrainLifecycleRpc,
  LifecycleIssue,
  LifecycleOperation,
  LifecycleResource,
  LifecycleStage,
  ProjectStatus,
  ScriptResult,
} from "./brain-lifecycle.ts";

export {
  BrainPushRpc,
  isPushEndpoint,
  PushEndpoint,
  PushKind,
  PushPayload,
  PushSessionID,
  PushSubscription,
  SignInId,
} from "./brain-push.ts";

/** Scaffold-only response, not a product RPC contract. */
export const Health = Schema.Struct({
  service: Schema.Literals(["brain", "worker"]),
  status: Schema.Literal("ok"),
});
