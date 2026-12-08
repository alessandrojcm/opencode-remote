import { Clock, Effect, Layer, Option } from "effect";
import { EffectFlock } from "@opencode/util/effect-flock";
import { FSUtil } from "@opencode/util/fs-util";

/**
 * How far OpenCode's lock clock is behind the real-time clock, in milliseconds.
 *
 * `EffectFlock` judges a lock stale by `performance.timeOrigin + performance.now()`, a monotonic
 * clock, minus the lock files' mtimes, which the real-time clock stamps. A Sprite's warm pause
 * freezes the monotonic clock while real time moves on, so in a long-lived Brain the lock clock
 * falls behind by every pause since boot, and a lock its holder abandoned looks fresh for days.
 */
const lockClockLag = Effect.map(
  Clock.currentTimeMillis,
  (now) => now - (performance.timeOrigin + performance.now()),
);

/**
 * Decorates `EffectFlock.node` so the mtimes it reads are moved onto its own clock. Its staleness
 * check, `lockClock - mtime`, then measures a lock's real age, and the stale-lock breaker clears
 * an abandoned lock (for example a `credential-refresh:<id>` lock a crashed Brain left behind)
 * after `staleMs` of real time instead of after the Brain has run that long unpaused.
 */
export const realtimeFlockReplacement = EffectFlock.node.replace(
  // SAFETY: the decoration only reads FSUtil, which the node's own deps already provide.
  EffectFlock.node.mapLayer(
    (layer) =>
      Layer.updateService(layer, FSUtil.Service, (fs) =>
        FSUtil.Service.of({
          ...fs,
          stat: (file) =>
            Effect.all([fs.stat(file), lockClockLag]).pipe(
              Effect.map(([info, lag]) => ({
                ...info,
                mtime: Option.map(info.mtime, (mtime) => new Date(mtime.getTime() - lag)),
              })),
            ),
        }),
      ) as never,
  ),
);
