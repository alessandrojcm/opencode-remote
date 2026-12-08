import { createHash } from "node:crypto";
import {
  isCanonicalDirectory,
  PushKind,
  PushSessionID,
  PushSubscription,
  SignInId,
  type PushPayload,
} from "@remote-opencode/contracts";
import { Schema } from "effect";

/**
 * The Brain's push delivery protocol (docs/push-delivery.md) as a pure state machine: the
 * `brain.push` runtime feeds it OpenCode events, RPC calls, timer ticks and send results, and
 * carries out the commands it returns in order. Nothing here performs I/O or reads a clock.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const PushLimits = {
  /** Sends per delivery, including the first. */
  maxAttempts: 5,
  /** Wait after attempt n fails (n = 1…4); a longer `Retry-After` wins, up to `maxRetryAfter`. */
  retryDelays: [2 * SECOND, 10 * SECOND, 30 * SECOND, 60 * SECOND],
  maxRetryAfter: 60 * SECOND,
  /** The runtime aborts one push service request after this and reports `timeout`. */
  attemptTimeout: 15 * SECOND,
  /** A delivery not accepted this long after its event is abandoned; bounds the push hold. */
  deadline: 3 * MINUTE,
  /** A presence report suppresses notifications for this long unless renewed. */
  presenceLease: 45 * SECOND,
  /** A subscription the PWA has not refreshed (it does on every signed-in launch) for this long is dropped. */
  staleAfter: 60 * DAY,
  /** Sign-ins with a subscription; bounds fan-out per event. */
  maxSubscriptions: 20,
  /** Push service storage for an undelivered message (the `TTL` header, seconds). */
  ttl: { completion: HOUR / SECOND, ask: 4 * (HOUR / SECOND) },
} as const;

const Instant = Schema.Finite;
const Directory = Schema.NonEmptyString;

const Notice = Schema.Struct({
  /** `turn:<sessionID>:<armed at>` or `ask:<request ID>`. */
  key: Schema.String,
  kind: PushKind,
  sessionID: PushSessionID,
  directory: Directory,
});

export type Notice = typeof Notice.Type;

const Delivery = Schema.Struct({
  /** `<notice key>|<Sign-in id>`: one delivery per notice and target. */
  id: Schema.String,
  notice: Notice,
  signInId: SignInId,
  endpoint: Schema.String,
  createdAt: Instant,
  deadline: Instant,
  attempts: Schema.Int,
  /** `sending`: an attempt is in flight (persisted before the request starts). */
  state: Schema.Literals(["pending", "sending"]),
  nextAt: Instant,
});

export type Delivery = typeof Delivery.Type;

/** What the Brain keeps on disk (`<state>/remote-opencode/push.json`). Presence is memory-only. */
export const PushStore = Schema.Struct({
  version: Schema.Literal(1),
  subscriptions: Schema.Array(
    Schema.Struct({ signInId: SignInId, subscription: PushSubscription, refreshedAt: Instant }),
  ),
  /** Turns whose end will notify. `missing`: absent from the last reconcile's active Sessions. */
  armed: Schema.Array(
    Schema.Struct({
      sessionID: PushSessionID,
      directory: Directory,
      since: Instant,
      missing: Schema.optional(Instant),
    }),
  ),
  /** Unsettled deliveries only; a settled one is dropped. */
  deliveries: Schema.Array(Delivery),
  /** Asks already notified, kept while they are pending, so a repeated or listed ask notifies once. */
  seen: Schema.Array(Schema.Struct({ key: Schema.String, at: Instant })),
});

export type PushStore = typeof PushStore.Type;

export interface Presence {
  readonly sessionID: string | null;
  readonly expiresAt: number;
}

export interface PushState {
  readonly store: PushStore;
  /** Visible presence by Sign-in id; lost on restart, which errs toward notifying. */
  readonly presence: Readonly<Record<string, Presence>>;
}

export const emptyStore: PushStore = {
  version: 1,
  subscriptions: [],
  armed: [],
  deliveries: [],
  seen: [],
};

/**
 * The state after a restart. An attempt that was in flight has an unknown outcome: it counts
 * as made and is retried now, so a push the service had already accepted can arrive twice.
 */
export const restore = (stored: PushStore, now: number): PushState => ({
  store: {
    ...stored,
    deliveries: stored.deliveries.map((delivery) =>
      delivery.state === "sending" ? { ...delivery, state: "pending", nextAt: now } : delivery,
    ),
  },
  presence: {},
});

export type Ask = {
  readonly kind: "permission" | "question";
  readonly requestID: string;
  readonly sessionID: string;
  readonly directory: string;
};

export type SendResult =
  | { readonly status: number; readonly retryAfter?: number | undefined }
  | { readonly error: "timeout" | "network" };

export type PushInput =
  | {
      readonly type: "subscribe";
      readonly signInId: string;
      readonly subscription: PushSubscription;
    }
  | { readonly type: "unsubscribe"; readonly signInId: string; readonly endpoint: string }
  | {
      readonly type: "presence";
      readonly signInId: string;
      readonly sessionID: string | null;
      readonly visible: boolean;
    }
  | { readonly type: "turn-started"; readonly sessionID: string; readonly directory: string }
  | {
      readonly type: "turn-ended";
      readonly sessionID: string;
      readonly outcome: "succeeded" | "failed" | "interrupted";
      /** OpenCode's interruption reason: `user`, `shutdown`, `superseded` or `inactivity`. */
      readonly reason?: string | undefined;
    }
  | ({ readonly type: "asked" } & Ask)
  | { readonly type: "answered"; readonly requestID: string }
  | {
      readonly type: "reconcile";
      /** When the snapshot below was read; only state older than this is judged by it. */
      readonly at: number;
      /** Executing Sessions and their directories (`Session.Service.active`). */
      readonly active: Readonly<Record<string, string>>;
      /** Asks still waiting for an answer. */
      readonly pending: readonly Ask[];
      /** Session IDs whose `push` hold `TaskHolds` reports. */
      readonly held: readonly string[];
    }
  | { readonly type: "tick" }
  | {
      readonly type: "sent";
      readonly delivery: string;
      /** The endpoint the send command targeted. */
      readonly endpoint: string;
      readonly result: SendResult;
    };

export type Settlement =
  | "accepted"
  | "gone"
  | "rejected"
  | "abandoned"
  | "suppressed"
  | "superseded"
  | "cancelled";

/** One Web Push request; the runtime encrypts `payload` for `subscription` and signs with VAPID. */
export interface SendCommand {
  readonly type: "send";
  readonly delivery: string;
  readonly subscription: PushSubscription;
  readonly payload: PushPayload;
  /** Seconds; the `TTL` header. */
  readonly ttl: number;
  readonly urgency: "normal" | "high";
  /** Collapses an undelivered older message for the same Session at the push service. */
  readonly topic: string;
}

/**
 * Executed in the order returned. `persist` writes `state.store` and must succeed before any
 * later command runs; `acquire`/`release` are the `{ kind: "push", id: sessionID }` hold;
 * `abort` cancels an in-flight request (one the provider already accepted may still arrive);
 * `settled` is for logs and metrics only.
 */
export type PushCommand =
  | { readonly type: "persist" }
  | { readonly type: "acquire"; readonly sessionID: string }
  | { readonly type: "release"; readonly sessionID: string }
  | SendCommand
  /** Abandon the in-flight request for a delivery that no longer matters. */
  | { readonly type: "abort"; readonly delivery: string }
  | { readonly type: "settled"; readonly delivery: string; readonly outcome: Settlement };

export type PushReply =
  | { readonly result: "subscribed" | "owned-elsewhere" | "full" }
  | { readonly result: "removed" | "not-found" }
  | { readonly leaseSeconds: number };

export interface PushStep {
  readonly state: PushState;
  readonly commands: readonly PushCommand[];
  /** The answer to a `subscribe`, `unsubscribe` or `presence` call. */
  readonly reply: PushReply | undefined;
}

const holdWanted = (store: PushStore) =>
  new Set([
    ...store.armed.map((turn) => turn.sessionID),
    ...store.deliveries.map((delivery) => delivery.notice.sessionID),
  ]);

const project = (directory: string) => directory.slice(directory.lastIndexOf("/") + 1);

/** `Topic` header: at most 32 base64url characters. */
const topic = (sessionID: string) =>
  createHash("sha256").update(sessionID).digest("base64url").slice(0, 32);

type Armed = PushStore["armed"][number];

/** Seen in a snapshot (or started again): no longer suspected of having ended. */
const present = ({ sessionID, directory, since }: Armed): Armed => ({
  sessionID,
  directory,
  since,
});

const endKinds = { succeeded: "completed", failed: "failed", interrupted: "stopped" } as const;

/** Only a Project Session can be named in a payload; MCP's `global` form owner cannot. */
const eligible = (sessionID: string, directory: string) =>
  Schema.is(PushSessionID)(sessionID) && isCanonicalDirectory(directory);

const isAsk = (kind: Notice["kind"]) => kind === "permission" || kind === "question";

/** One step of the protocol at time `now`. */
export const step = (state: PushState, input: PushInput, now: number): PushStep => {
  let store = state.store;
  let presence = state.presence;
  let reply: PushReply | undefined;
  const settled: PushCommand[] = [];
  const sends: SendCommand[] = [];
  const aborts: string[] = [];
  /** Settling the delivery this `sent` result answers needs no abort. */
  const resulted = input.type === "sent" ? input.delivery : undefined;
  let renew: ReadonlySet<string> = new Set();
  let held: readonly string[] | undefined;

  const settle = (match: (delivery: Delivery) => boolean, outcome: Settlement) => {
    const [gone, kept] = partition(store.deliveries, match);

    for (const delivery of gone) {
      // Settled by something other than its own result while a request is out: stop it.
      if (delivery.state === "sending" && delivery.id !== resulted) aborts.push(delivery.id);
      settled.push({ type: "settled", delivery: delivery.id, outcome });
    }

    store = { ...store, deliveries: kept };
  };

  const see = (key: string) => {
    if (store.seen.some((entry) => entry.key === key)) return false;
    store = { ...store, seen: [...store.seen, { key, at: now }] };

    return true;
  };

  /** Fans a notice out to every subscription; it replaces older unsettled ones for the Session. */
  const notify = (notice: Notice) => {
    settle((delivery) => delivery.notice.sessionID === notice.sessionID, "superseded");
    store = {
      ...store,
      deliveries: [
        ...store.deliveries,
        ...store.subscriptions.map(({ signInId, subscription }): Delivery => ({
          id: `${notice.key}|${signInId}`,
          notice,
          signInId,
          endpoint: subscription.endpoint,
          createdAt: now,
          deadline: now + PushLimits.deadline,
          attempts: 0,
          state: "pending",
          nextAt: now,
        })),
      ],
    };
  };

  const disarm = (sessionID: string) => {
    const turn = store.armed.find((armed) => armed.sessionID === sessionID);

    store = { ...store, armed: store.armed.filter((armed) => armed.sessionID !== sessionID) };

    return turn;
  };

  const dropSubscription = (endpoint: string) => {
    store = {
      ...store,
      subscriptions: store.subscriptions.filter((sub) => sub.subscription.endpoint !== endpoint),
    };
  };

  const before = holdWanted(store);
  const stored = JSON.stringify(store);

  switch (input.type) {
    case "subscribe": {
      const { endpoint } = input.subscription;
      const owner = store.subscriptions.find((sub) => sub.subscription.endpoint === endpoint);

      const own = store.subscriptions.find((sub) => sub.signInId === input.signInId);

      if (owner && owner.signInId !== input.signInId) {
        reply = { result: "owned-elsewhere" };
        break;
      }

      if (!own && store.subscriptions.length >= PushLimits.maxSubscriptions) {
        reply = { result: "full" };
        break;
      }

      if (own && own.subscription.endpoint !== endpoint)
        settle((delivery) => delivery.signInId === input.signInId, "superseded");
      store = {
        ...store,
        subscriptions: [
          ...store.subscriptions.filter((sub) => sub.signInId !== input.signInId),
          { signInId: input.signInId, subscription: input.subscription, refreshedAt: now },
        ],
      };
      reply = { result: "subscribed" };
      break;
    }

    case "unsubscribe": {
      const own = store.subscriptions.find(
        (sub) => sub.signInId === input.signInId && sub.subscription.endpoint === input.endpoint,
      );

      if (!own) {
        reply = { result: "not-found" };
        break;
      }

      dropSubscription(input.endpoint);
      settle((delivery) => delivery.endpoint === input.endpoint, "cancelled");
      reply = { result: "removed" };
      break;
    }

    case "presence": {
      const { [input.signInId]: _, ...others } = presence;

      presence =
        input.visible && input.sessionID
          ? {
              ...others,
              [input.signInId]: {
                sessionID: input.sessionID,
                expiresAt: now + PushLimits.presenceLease,
              },
            }
          : others;
      reply = { leaseSeconds: PushLimits.presenceLease / SECOND };
      break;
    }

    case "turn-started": {
      if (!eligible(input.sessionID, input.directory)) break;

      if (!store.armed.some((armed) => armed.sessionID === input.sessionID))
        store = {
          ...store,
          armed: [
            ...store.armed,
            { sessionID: input.sessionID, directory: input.directory, since: now },
          ],
        };
      else
        store = {
          ...store,
          armed: store.armed.map((armed) =>
            armed.sessionID === input.sessionID ? present(armed) : armed,
          ),
        };
      break;
    }

    case "turn-ended": {
      // A shutdown interruption resumes after the restart; the turn stays armed.
      if (input.outcome === "interrupted" && input.reason === "shutdown") break;
      const turn = disarm(input.sessionID);

      // Unarmed: a replayed or duplicate end. The User interrupted or replaced the turn: no news.
      if (!turn || (input.outcome === "interrupted" && input.reason !== "inactivity")) break;
      // Each armed turn is consumed by exactly one end, so it notifies at most once.
      notify({
        key: `turn:${turn.sessionID}:${turn.since}`,
        kind: endKinds[input.outcome],
        sessionID: turn.sessionID,
        directory: turn.directory,
      });
      break;
    }

    case "asked": {
      const key = `ask:${input.requestID}`;

      if (eligible(input.sessionID, input.directory) && see(key))
        notify({ key, kind: input.kind, sessionID: input.sessionID, directory: input.directory });
      break;
    }

    case "answered": {
      settle((delivery) => delivery.notice.key === `ask:${input.requestID}`, "cancelled");
      break;
    }

    case "reconcile": {
      const pending = new Set(input.pending.map((ask) => `ask:${ask.requestID}`));

      // Turns that ended unobserved: absent from two snapshots in a row, so not an event in flight.
      const ended: Armed[] = [];

      store = {
        ...store,
        armed: store.armed.flatMap((armed) => {
          if (armed.sessionID in input.active || armed.since >= input.at) return [present(armed)];

          if (armed.missing === undefined) return [{ ...armed, missing: input.at }];
          ended.push(armed);

          return [];
        }),
      };

      for (const turn of ended)
        notify({
          key: `turn:${turn.sessionID}:${turn.since}`,
          kind: "ended",
          sessionID: turn.sessionID,
          directory: turn.directory,
        });

      // Active Sessions this instance never saw start (a reload mid-turn) are armed now.
      for (const [sessionID, directory] of Object.entries(input.active))
        if (eligible(sessionID, directory) && !store.armed.some((a) => a.sessionID === sessionID))
          store = { ...store, armed: [...store.armed, { sessionID, directory, since: now }] };

      // Asks answered unobserved stop retrying; asks missed while away are notified now.
      settle(
        (delivery) =>
          isAsk(delivery.notice.kind) &&
          !pending.has(delivery.notice.key) &&
          delivery.createdAt < input.at,
        "cancelled",
      );

      for (const ask of input.pending) {
        const key = `ask:${ask.requestID}`;

        if (eligible(ask.sessionID, ask.directory) && see(key))
          notify({ key, kind: ask.kind, sessionID: ask.sessionID, directory: ask.directory });
      }

      store = {
        ...store,
        seen: store.seen.filter((entry) => pending.has(entry.key) || entry.at >= input.at),
      };

      // Expired or long-unrefreshed subscriptions are dropped with their deliveries.
      for (const sub of store.subscriptions)
        if (
          (sub.subscription.expirationTime !== null && sub.subscription.expirationTime <= now) ||
          sub.refreshedAt <= now - PushLimits.staleAfter
        ) {
          dropSubscription(sub.subscription.endpoint);
          settle((delivery) => delivery.endpoint === sub.subscription.endpoint, "gone");
        }

      renew = holdWanted(store);
      held = input.held;
      break;
    }

    case "tick": {
      presence = Object.fromEntries(
        Object.entries(presence).filter(([, seen]) => seen.expiresAt > now),
      );

      const visible = new Set(Object.values(presence).map((seen) => seen.sessionID));

      // Past the deadline, or out of attempts (a restart can leave a counted last attempt pending).
      settle(
        (delivery) =>
          delivery.state === "pending" &&
          (delivery.deadline <= now || delivery.attempts >= PushLimits.maxAttempts),
        "abandoned",
      );
      settle(
        (delivery) =>
          delivery.state === "pending" &&
          delivery.nextAt <= now &&
          visible.has(delivery.notice.sessionID),
        "suppressed",
      );

      store = {
        ...store,
        deliveries: store.deliveries.map((delivery) => {
          if (delivery.state !== "pending" || delivery.nextAt > now) return delivery;

          const subscription = store.subscriptions.find(
            (sub) => sub.subscription.endpoint === delivery.endpoint,
          )?.subscription;

          if (!subscription) return delivery;
          const ask = isAsk(delivery.notice.kind);

          sends.push({
            type: "send",
            delivery: delivery.id,
            subscription,
            payload: {
              v: 1,
              kind: delivery.notice.kind,
              directory: delivery.notice.directory,
              sessionID: delivery.notice.sessionID,
              project: project(delivery.notice.directory),
              at: delivery.createdAt,
            },
            ttl: ask ? PushLimits.ttl.ask : PushLimits.ttl.completion,
            urgency: ask ? "high" : "normal",
            topic: topic(delivery.notice.sessionID),
          });

          return { ...delivery, state: "sending", attempts: delivery.attempts + 1 };
        }),
      };
      break;
    }

    case "sent": {
      const delivery = store.deliveries.find((candidate) => candidate.id === input.delivery);
      const { result } = input;
      const status = "status" in result ? result.status : undefined;

      // The push service says the subscription is dead, even for a delivery settled meanwhile.
      if (status === 404 || status === 410) {
        dropSubscription(input.endpoint);
        settle((candidate) => candidate.endpoint === input.endpoint, "gone");
        break;
      }

      // Settled while in flight (answered, superseded, unsubscribed): the result changes nothing.
      if (!delivery || delivery.state !== "sending") break;

      if (status !== undefined && status >= 200 && status < 300) {
        settle((candidate) => candidate.id === delivery.id, "accepted");
        break;
      }

      const retryable = status === undefined || status === 429 || status >= 500;

      const wait = Math.max(
        PushLimits.retryDelays[delivery.attempts - 1] ?? Infinity,
        Math.min(
          "retryAfter" in result && result.retryAfter !== undefined
            ? result.retryAfter * SECOND
            : 0,
          PushLimits.maxRetryAfter,
        ),
      );

      if (!retryable) settle((candidate) => candidate.id === delivery.id, "rejected");
      else if (delivery.attempts >= PushLimits.maxAttempts || now + wait >= delivery.deadline)
        settle((candidate) => candidate.id === delivery.id, "abandoned");
      else
        store = {
          ...store,
          deliveries: store.deliveries.map((candidate) =>
            candidate.id === delivery.id
              ? { ...candidate, state: "pending", nextAt: now + wait }
              : candidate,
          ),
        };
      break;
    }
  }

  const after = holdWanted(store);

  const acquire = [...after].filter((sessionID) => !before.has(sessionID) || renew.has(sessionID));

  const release = held
    ? held.filter((sessionID) => !after.has(sessionID))
    : [...before].filter((sessionID) => !after.has(sessionID));

  const commands: PushCommand[] = [
    ...(JSON.stringify(store) === stored ? [] : [{ type: "persist" } as const]),
    ...acquire.map((sessionID) => ({ type: "acquire", sessionID }) as const),
    ...aborts.map((delivery) => ({ type: "abort", delivery }) as const),
    ...settled,
    ...sends,
    ...release.map((sessionID) => ({ type: "release", sessionID }) as const),
  ];

  return { state: { store, presence }, commands, reply };
};

const partition = <A>(items: readonly A[], match: (item: A) => boolean) => {
  const yes: A[] = [];
  const no: A[] = [];

  for (const item of items) (match(item) ? yes : no).push(item);

  return [yes, no] as const;
};
