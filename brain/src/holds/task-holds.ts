import { createHash } from "node:crypto";
import { type HoldInfo, type HoldOwner } from "@remote-opencode/contracts";
import { Context, Duration, Effect, Layer, Ref, Schedule, Semaphore, type Scope } from "effect";
import { isSpriteHoldName, SpriteHolds } from "./sprite-holds.ts";

export interface AcquireOptions {
  /** How long the hold lasts without a renewal: an owner that stops renewing has abandoned it. */
  readonly for: Duration.Input;
  readonly purpose?: string | undefined;
}

/**
 * The Brain's shared pause holds. Every consumer (turns, lifecycle work, pending logins, push
 * delivery) takes a hold here instead of calling the Sprite runtime itself, so holds outlive the
 * plugin instance that took them: a reloaded plugin finds its holds still in place and renews
 * them, and work nobody renews expires on its own.
 */
export interface TaskHoldsInterface {
  /** Takes or extends `owner`'s hold until at least `for` from now. */
  readonly acquire: (owner: HoldOwner, options: AcquireOptions) => Effect.Effect<void>;
  /** Ends `owner`'s hold now; one that is not held is ignored. */
  readonly release: (owner: HoldOwner) => Effect.Effect<void>;
  /** Holds `owner` for the scope's lifetime, renewing it while the scope is open. */
  readonly scoped: (
    owner: HoldOwner,
    options: AcquireOptions,
  ) => Effect.Effect<void, never, Scope.Scope>;
  /** Every live hold. */
  readonly holds: Effect.Effect<readonly HoldInfo[]>;
}

export interface TaskHoldsOptions {
  /** How often live holds refresh their Sprite-side hold and expired ones are dropped (1 minute). */
  readonly heartbeat?: Duration.Input;
  /**
   * The Sprite-side expiry each refresh sets, capped at the hold's own end (5 minutes): if the
   * Brain dies, its holds free the Sprite this long after the last refresh at the latest.
   */
  readonly taskExpiry?: Duration.Input;
}

const key = (owner: HoldOwner) => `${owner.kind}\u0000${owner.id}`;

/**
 * The Sprite-side hold name for an owner (its Sprite Task on Sprites 1): `brain-<kind>-<id>` when
 * the ID already uses the lowercase, numeric, and dash alphabet, otherwise a readable normalized
 * prefix plus a hash of the exact owner, so two owners never share (and so never release) one hold.
 */
export function holdName(owner: HoldOwner) {
  if (owner.id.length <= 120 && isSpriteHoldName(owner.id))
    return `brain-${owner.kind}-${owner.id}`;

  const hash = createHash("sha256").update(key(owner)).digest("hex").slice(0, 16);

  const readable = owner.id
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");

  return `brain-${owner.kind}-${readable ? `${readable}-` : ""}${hash}`;
}

interface Held {
  readonly owner: HoldOwner;
  readonly purpose: string | undefined;
  readonly deadline: number;
}

export class TaskHolds extends Context.Service<TaskHolds, TaskHoldsInterface>()(
  "@remote-opencode/TaskHolds",
) {
  static readonly layer = (options: TaskHoldsOptions = {}) =>
    Layer.effect(
      TaskHolds,
      Effect.gen(function* () {
        const sprite = yield* SpriteHolds;
        const heartbeat = Duration.fromInputUnsafe(options.heartbeat ?? "1 minute");

        const taskExpiry = Duration.toMillis(
          Duration.fromInputUnsafe(options.taskExpiry ?? "5 minutes"),
        );

        const held = yield* Ref.make<Readonly<Record<string, Held>>>({});
        // One writer at a time, so a release's DELETE can never overtake an acquire's PUT.
        const lock = yield* Semaphore.make(1);

        const now = Effect.clockWith((clock) => clock.currentTimeMillis);

        /**
         * Refreshes one hold on the Sprite, retrying briefly; a failure that outlasts the
         * retries waits for the next heartbeat.
         */
        const refresh = (hold: Held, at: number) =>
          sprite
            .hold(holdName(hold.owner), Duration.millis(Math.min(taskExpiry, hold.deadline - at)))
            .pipe(
              Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 3 }),
              Effect.catch((error) =>
                Effect.logWarning("Sprite hold refresh failed; retrying on the next heartbeat", {
                  owner: hold.owner,
                  error: error.message,
                }),
              ),
            );

        const drop = (owner: HoldOwner) =>
          sprite.release(holdName(owner)).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Sprite hold release failed; it expires on its own", {
                owner,
                error: error.message,
              }),
            ),
          );

        const acquire: TaskHoldsInterface["acquire"] = (owner, acquired) =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              const at = yield* now;
              const until = at + Duration.toMillis(Duration.fromInputUnsafe(acquired.for));
              const previous = (yield* Ref.get(held))[key(owner)];

              const hold: Held = {
                owner,
                purpose: acquired.purpose ?? previous?.purpose,
                deadline: Math.max(until, previous?.deadline ?? 0),
              };

              yield* Ref.update(held, (current) => ({ ...current, [key(owner)]: hold }));

              if (!previous) yield* Effect.logInfo("hold taken", { owner, purpose: hold.purpose });

              yield* refresh(hold, at);
            }),
          );

        const release: TaskHoldsInterface["release"] = (owner) =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              const removed = yield* Ref.modify(held, (current) => {
                if (!(key(owner) in current)) return [false, current];

                const { [key(owner)]: _, ...rest } = current;

                return [true, rest];
              });

              if (!removed) return;

              yield* Effect.logInfo("hold released", { owner });
              yield* drop(owner);
            }),
          );

        /** Drops holds nobody renewed in time, then refreshes the rest. */
        const beat = lock.withPermits(1)(
          Effect.gen(function* () {
            const at = yield* now;

            const expired = yield* Ref.modify(held, (current) => {
              const gone = Object.values(current).filter((hold) => hold.deadline <= at);

              if (gone.length === 0) return [gone, current];

              return [
                gone,
                Object.fromEntries(
                  Object.entries(current).filter(([, hold]) => hold.deadline > at),
                ),
              ];
            });

            for (const hold of expired) {
              yield* Effect.logWarning(
                "hold expired without renewal; treating its work as abandoned",
                {
                  owner: hold.owner,
                  purpose: hold.purpose,
                },
              );
              yield* drop(hold.owner);
            }

            yield* Effect.forEach(
              Object.values(yield* Ref.get(held)),
              (hold) => refresh(hold, at),
              {
                discard: true,
              },
            );
          }),
        );

        yield* beat.pipe(Effect.repeat(Schedule.spaced(heartbeat)), Effect.forkScoped);

        return TaskHolds.of({
          acquire,
          release,
          scoped: (owner, acquired) =>
            Effect.gen(function* () {
              yield* Effect.acquireRelease(acquire(owner, acquired), () => release(owner));

              // Renew well inside the hold's lifetime, so it never lapses while the scope lives.
              const renewEvery = Duration.toMillis(Duration.fromInputUnsafe(acquired.for)) / 3;

              yield* acquire(owner, acquired).pipe(
                Effect.delay(Duration.millis(renewEvery)),
                Effect.forever,
                Effect.forkScoped,
              );
            }),
          holds: Ref.get(held).pipe(
            Effect.map((current) =>
              Object.values(current).map((hold): HoldInfo => {
                const info = {
                  owner: hold.owner,
                  expiresAt: new Date(hold.deadline).toISOString(),
                  task: holdName(hold.owner),
                };

                return hold.purpose === undefined ? info : { ...info, purpose: hold.purpose };
              }),
            ),
          ),
        });
      }),
    );
}
