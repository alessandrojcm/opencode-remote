import {
  checkSpriteName,
  Sprites,
  type RestrictedCredential,
  type SpritesError,
} from "@remote-opencode/sprites";
import { privateSpriteOrigin } from "@remote-opencode/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import { SpriteExec } from "./sprites-exec.ts";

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

/** Read only the exit frame. Neither stdout nor stderr is retained or relayed. */
const exit = (socket: WebSocket) =>
  Effect.callback<void, RecoveryFailure>((resume) => {
    const message = (event: MessageEvent) => {
      if (!(event.data instanceof ArrayBuffer)) return resume(Effect.fail(failed()));
      const frame = new Uint8Array(event.data);

      if (frame[0] !== 3) return;

      if (frame.length !== 2 || frame[1] !== 0) return resume(Effect.fail(failed()));
      resume(Effect.void);
    };

    const closed = () => resume(Effect.fail(failed()));
    socket.addEventListener("message", message);
    socket.addEventListener("close", closed);
    socket.addEventListener("error", closed);

    try {
      socket.send(new Uint8Array([4]));
    } catch {
      resume(Effect.fail(failed()));
    }

    return Effect.sync(() => {
      socket.removeEventListener("message", message);
      socket.removeEventListener("close", closed);
      socket.removeEventListener("error", closed);
    });
  });

export class ConfigRecovery extends Context.Service<ConfigRecovery, RecoveryInterface>()(
  "@remote-opencode/WorkerConfigRecovery",
) {
  static readonly layer = (name: string, origin: string, credential: RestrictedCredential) =>
    Layer.effect(
      ConfigRecovery,
      Effect.gen(function* () {
        const exec = yield* SpriteExec;
        const sprites = yield* Sprites;

        return ConfigRecovery.of({
          restore: Effect.scoped(
            Effect.gen(function* () {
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

              const socket = yield* exec
                .open(credential, name, RECOVERY_COMMAND)
                .pipe(Effect.mapError(failed));

              yield* exit(socket).pipe(Effect.timeout("120 seconds"), Effect.mapError(failed));
            }),
          ),
        });
      }),
    );
  static readonly layerTest = (restore: Effect.Effect<void, RecoveryFailure>) =>
    Layer.succeed(ConfigRecovery, ConfigRecovery.of({ restore }));
}
