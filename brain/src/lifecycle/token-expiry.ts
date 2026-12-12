import { Sprites, SpritesError } from "@remote-opencode/sprites";
import { Clock, Duration, Effect, FileSystem, Redacted, Ref, Schedule } from "effect";

/** How long before its token expires the Brain starts warning. */
export const TOKEN_EXPIRY_WARNING = Duration.days(30);

/** The warning for a token expiring at `expiresAt` when it is `now`; none when far off or unbounded. */
export function tokenExpiryWarning(expiresAt: string | null, now: number): string | undefined {
  if (expiresAt === null) return undefined;

  const at = Date.parse(expiresAt);

  if (!Number.isFinite(at)) return "The Brain's Sprites token reports an unreadable expiry";

  if (at - now > Duration.toMillis(TOKEN_EXPIRY_WARNING)) return undefined;

  return at <= now
    ? `The Brain's Sprites token expired at ${expiresAt}; run the Deploy workflow to renew it`
    : `The Brain's Sprites token expires at ${expiresAt}; run the Deploy workflow to renew it`;
}

/**
 * The Brain's Sprites token, read from its private file at each use, so a rotated token
 * (written atomically by the deployment stack's host setup) applies from the next call.
 * The value never leaves the redacted wrapper; a missing or empty file is an `invalid` failure.
 */
export const readSpritesToken = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file)).pipe(
    Effect.mapError(() => new SpritesError({ reason: "invalid" })),
    Effect.flatMap((text) =>
      text.trim() === ""
        ? Effect.fail(new SpritesError({ reason: "invalid" }))
        : Effect.succeed(Redacted.make(text.trim())),
    ),
  );

/**
 * Reads the Brain's live token (`tokens/self`) now and every `interval`. A token within
 * `TOKEN_EXPIRY_WARNING` of expiry, or one that cannot be read, is logged and recorded in
 * `warning`, which the token status RPC reports; a healthy check clears it.
 */
export const watchTokenExpiry = Effect.fn("Brain.watchTokenExpiry")(function* (
  warning: Ref.Ref<string | undefined>,
  interval: Duration.Input = "12 hours",
) {
  const sprites = yield* Sprites;

  const check = Effect.gen(function* () {
    const self = yield* sprites.tokenSelf();
    const message = tokenExpiryWarning(self.expiresAt, yield* Clock.currentTimeMillis);

    yield* Ref.set(warning, message);

    if (message)
      yield* Effect.logWarning(message, {
        expiresAt: self.expiresAt,
        spritesCreated: self.spritesCreated,
        maxSprites: self.maxSprites,
      });
  }).pipe(
    Effect.catchTag("SpritesError", (error) =>
      Ref.set(warning, "The Brain's Sprites token could not be checked").pipe(
        Effect.andThen(
          Effect.logWarning("The Brain's Sprites token could not be checked", {
            code: error.code,
          }),
        ),
      ),
    ),
  );

  yield* check.pipe(Effect.repeat(Schedule.spaced(interval)));
});
