import { BrainTaskRpc } from "@remote-opencode/contracts";
import { Plugin } from "@opencode/plugin/effect";
import { Effect, Schedule, Stream, type Scope } from "effect";
import { BRAIN_HOST_VERSION, BrainHost } from "../host.ts";

export const serverVersion = BRAIN_HOST_VERSION;

/**
 * How long a turn's hold lasts without renewal. The plugin renews every minute while the turn
 * runs, so this is only how long an orphaned hold (the server gone mid-turn) keeps the Sprite
 * awake.
 */
const TURN_HOLD = "5 minutes";

const RECONCILE_EVERY = "1 minute";

const ENDED = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.deleted",
]);

const turn = (id: string) => ({ kind: "turn", id });

/**
 * `brain.task`: holds the Brain awake while any Session executes. Only the instance at the
 * Brain's RPC Location acts; it sees every Location's events.
 *
 * Its holds live in the host, not in this instance, so a reload or a later plugin's restart
 * never releases a running turn's hold. On setup (after a reload, or after a server restart
 * once interrupted turns resume) it rebuilds the turn holds from the Sessions executing now,
 * then follows execution events, and every minute reconciles again with the process's active
 * Sessions, which also renews them.
 */
export default Plugin.define<Scope.Scope | BrainHost>({
  id: "brain.task",
  effect: Effect.fn("brain.task.setup")(function* (context) {
    const host = yield* BrainHost;

    if (context.location.directory !== host.brainDirectory) return;

    // A failed registration fails setup, so `/api/plugin` reports brain.task as failed.
    yield* context.rpc.register(BrainTaskRpc, { holds: () => host.holds.holds }).pipe(Effect.orDie);

    /** Exactly the executing Sessions hold a turn; each one held is renewed. */
    const reconcile = Effect.gen(function* () {
      const active = yield* host.activeSessions;

      for (const hold of yield* host.holds.holds)
        if (hold.owner.kind === "turn" && !active.has(hold.owner.id))
          yield* host.holds.release(hold.owner);

      for (const id of active)
        yield* host.holds.acquire(turn(id), { for: TURN_HOLD, purpose: "turn" });
    }).pipe(Effect.withSpan("brain.task.reconcile"));

    yield* reconcile;
    yield* Effect.logInfo("brain.task ready", {
      turns: (yield* host.holds.holds).filter((hold) => hold.owner.kind === "turn").length,
    });

    yield* context.event.subscribe().pipe(
      Stream.runForEach((event) => {
        if (event.type === "session.execution.started")
          return host.holds.acquire(turn(event.data.sessionID), {
            for: TURN_HOLD,
            purpose: "turn",
          });

        if (ENDED.has(event.type) && "data" in event && "sessionID" in event.data)
          return host.holds.release(turn(String(event.data.sessionID)));

        return Effect.void;
      }),
      Effect.catchCause((cause) => Effect.logError("brain.task event stream ended", { cause })),
      Effect.forkScoped,
    );

    yield* reconcile.pipe(
      Effect.repeat(Schedule.spaced(RECONCILE_EVERY)),
      Effect.catchCause((cause) => Effect.logError("brain.task reconcile stopped", { cause })),
      Effect.forkScoped,
    );

    // No finalizer touches the holds: the next instance (or the holds' expiry) owns them.
  }),
});
