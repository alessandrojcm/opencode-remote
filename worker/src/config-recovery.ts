import {
  checkSpriteName,
  Sprites,
  type RestrictedCredential,
  type SpritesError,
} from "@remote-opencode/sprites";
import { privateSpriteOrigin } from "@remote-opencode/contracts";
import { Context, Effect, Layer, Schema } from "effect";

/** The only command the Control plane can run on the Brain out of band. */
export const RECOVERY_COMMAND = [
  "node",
  "/home/sprite/remote-opencode/brain/bin/brain-recover.mjs",
] as const;

export class RecoveryFailure extends Schema.TaggedError<RecoveryFailure>()("RecoveryFailure", {}) {}

export interface RecoveryInterface {
  readonly restore: Effect.Effect<void, RecoveryFailure>;
}

const failed = () => new RecoveryFailure();

export class ConfigRecovery extends Context.Service<ConfigRecovery, RecoveryInterface>()(
  "@remote-opencode/WorkerConfigRecovery",
) {
  static readonly layer = (name: string, origin: string, credential: RestrictedCredential) =>
    Layer.effect(
      ConfigRecovery,
      Effect.gen(function* () {
        const sprites = yield* Sprites;

        return ConfigRecovery.of({
          restore: Effect.gen(function* () {
            if (credential.prefix !== "brain-") return yield* failed();
            yield* Effect.suspend((): Effect.Effect<void, SpritesError> =>
              checkSpriteName(credential, name),
            ).pipe(Effect.mapError(failed));

            const expected = privateSpriteOrigin(origin);

            if (!expected) return yield* failed();

            const info = yield* sprites
              .get(name)
              .pipe(Effect.timeout("30 seconds"), Effect.mapError(failed));

            const actual = info.url ? privateSpriteOrigin(info.url) : undefined;

            if (!actual || actual.origin !== expected.origin) return yield* failed();

            // Only the exit status: neither stdout nor stderr is kept or relayed.
            const result = yield* sprites
              .exec(name, RECOVERY_COMMAND, { timeout: "120 seconds", discardOutput: true })
              .pipe(Effect.mapError(failed));

            if (result.exitCode !== 0) return yield* failed();
          }),
        });
      }),
    );
  static readonly layerTest = (restore: Effect.Effect<void, RecoveryFailure>) =>
    Layer.succeed(ConfigRecovery, ConfigRecovery.of({ restore }));
}
