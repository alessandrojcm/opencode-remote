import { Schema } from "effect";
import { describe, expect, test } from "vite-plus/test";
import {
  emptyStore,
  PushLimits,
  PushStore,
  restore,
  step,
  type PushCommand,
  type PushInput,
  type PushState,
  type SendCommand,
  type SendResult,
} from "../src/push/protocol.ts";

const phone = "0b0f3c0e-7c55-4a1b-9e4e-2f7a6d1f9b10";
const laptop = "6a1d2b3c-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const directory = "/projects/owner/app";

const subscription = (name: string) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
  expirationTime: null,
  keys: { p256dh: `B${"A".repeat(86)}`, auth: "A".repeat(22) },
});

/**
 * Drives the protocol the way the brain.push runtime will: inputs in order at explicit times,
 * collecting every command and keeping the set of push holds the commands leave in place.
 */
const brain = (state: PushState = { store: emptyStore, presence: {} }) => {
  let now = 0;
  const holds = new Set<string>();
  const log: PushCommand[] = [];

  const self = {
    get state() {
      return state;
    },
    holds,
    log,
    at(time: number) {
      now = time;

      return self;
    },
    send(input: PushInput) {
      const result = step(state, input, now);

      state = result.state;
      log.push(...result.commands);

      for (const command of result.commands) {
        if (command.type === "acquire") holds.add(command.sessionID);

        if (command.type === "release") holds.delete(command.sessionID);
      }

      return result;
    },
    /** Sends due now, as `tick` emits them. */
    tick() {
      return self
        .send({ type: "tick" })
        .commands.filter((command): command is SendCommand => command.type === "send");
    },
    /** The push service's answer to a send. */
    result(send: SendCommand, result: SendResult) {
      return self.send({
        type: "sent",
        delivery: send.delivery,
        endpoint: send.subscription.endpoint,
        result,
      });
    },
    subscribe(signInId: string, name = signInId) {
      return self.send({ type: "subscribe", signInId, subscription: subscription(name) });
    },
  };

  return self;
};

const outcomes = (log: readonly PushCommand[]) =>
  log.flatMap((command) => (command.type === "settled" ? [command.outcome] : []));

const started = (sessionID: string) => ({ type: "turn-started", sessionID, directory }) as const;

const ended = (sessionID: string, outcome: "succeeded" | "failed" | "interrupted" = "succeeded") =>
  ({ type: "turn-ended", sessionID, outcome }) as const;

describe("turn completion and the push hold", () => {
  test("the push hold is taken when the turn starts and released only once delivery settles", () => {
    const b = brain();

    b.subscribe(phone);

    // Taken alongside brain.task's turn hold, long before the turn hold is released.
    expect(b.send(started("ses_1")).commands).toEqual([
      { type: "persist" },
      { type: "acquire", sessionID: "ses_1" },
    ]);
    b.at(60_000).send(ended("ses_1"));
    expect(b.holds).toEqual(new Set(["ses_1"]));

    const [send] = b.tick();

    expect(send).toMatchObject({
      payload: { v: 1, kind: "completed", directory, sessionID: "ses_1", project: "app" },
      ttl: 3600,
      urgency: "normal",
    });
    expect(send!.topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(b.holds).toEqual(new Set(["ses_1"]));

    expect(b.at(60_300).result(send!, { status: 201 }).commands).toEqual([
      { type: "persist" },
      { type: "settled", delivery: send!.delivery, outcome: "accepted" },
      { type: "release", sessionID: "ses_1" },
    ]);
    expect(b.holds.size).toBe(0);
  });

  test("with no subscriptions the hold ends with the turn", () => {
    const b = brain();

    b.send(started("ses_1"));
    b.send(ended("ses_1"));
    expect(b.holds.size).toBe(0);
    expect(b.tick()).toEqual([]);
  });

  test("every write that a send depends on is persisted before the send is issued", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));

    const commands = b.send({ type: "tick" }).commands.map((command) => command.type);

    expect(commands).toEqual(["persist", "send"]);
  });

  test("a failed turn and an inactivity stop notify; a User interruption or replacement does not", () => {
    const b = brain();

    b.subscribe(phone);

    const kinds = (end: PushInput) => {
      b.send(started("ses_1"));
      b.send(end);

      return b.tick().map((send) => send.payload.kind);
    };

    expect(kinds(ended("ses_1", "failed"))).toEqual(["failed"]);
    expect(kinds({ ...ended("ses_1", "interrupted"), reason: "inactivity" })).toEqual(["stopped"]);
    expect(kinds({ ...ended("ses_1", "interrupted"), reason: "user" })).toEqual([]);
    expect(kinds({ ...ended("ses_1", "interrupted"), reason: "superseded" })).toEqual([]);
  });

  test("a shutdown interruption keeps the turn armed for its resumption after restart", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send({ ...ended("ses_1", "interrupted"), reason: "shutdown" });
    expect(b.holds).toEqual(new Set(["ses_1"]));

    const resumed = brain(restore(b.state.store, 5_000)).at(5_000);

    resumed.send({
      type: "reconcile",
      at: 5_000,
      active: { ses_1: directory },
      pending: [],
      held: [],
    });
    expect(resumed.holds).toEqual(new Set(["ses_1"]));
    resumed.send(ended("ses_1"));
    expect(resumed.tick().map((send) => send.payload.kind)).toEqual(["completed"]);
  });

  test("only Project Sessions notify: MCP's global form owner and odd directories are ignored", () => {
    const b = brain();

    b.subscribe(phone);
    b.send({ type: "asked", kind: "question", requestID: "frm_1", sessionID: "global", directory });
    b.send({
      type: "asked",
      kind: "question",
      requestID: "frm_2",
      sessionID: "ses_1",
      directory: "/projects/../etc",
    });
    expect(b.tick()).toEqual([]);
    expect(b.holds.size).toBe(0);
  });

  test("a duplicate or replayed end notifies once", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));
    b.send(ended("ses_1"));
    expect(b.tick()).toHaveLength(1);
  });

  test("a newer notice for the Session supersedes an unsent older one", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));
    b.send(started("ses_1"));
    b.send({ type: "asked", kind: "question", requestID: "frm_1", sessionID: "ses_1", directory });

    expect(outcomes(b.log)).toEqual(["superseded"]);
    expect(b.tick().map((send) => send.payload.kind)).toEqual(["question"]);
  });
});

describe("events missed across reloads and restarts", () => {
  test("a turn that ends unobserved is notified as ended after two snapshots without it", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));

    const reconcile = (at: number) =>
      b.at(at).send({ type: "reconcile", at, active: {}, pending: [], held: [...b.holds] });

    // The first absence may be an end event still queued behind the snapshot.
    reconcile(60_000);
    expect(b.tick()).toEqual([]);
    reconcile(120_000);
    expect(b.tick().map((send) => send.payload.kind)).toEqual(["ended"]);
  });

  test("a turn armed after the snapshot was read is not judged by it", () => {
    const b = brain();

    b.subscribe(phone);
    b.at(10_000).send(started("ses_1"));

    // Two reconciles from a snapshot read before the turn started.
    b.at(20_000).send({
      type: "reconcile",
      at: 5_000,
      active: {},
      pending: [],
      held: [...b.holds],
    });
    b.at(30_000).send({
      type: "reconcile",
      at: 5_000,
      active: {},
      pending: [],
      held: [...b.holds],
    });

    expect(b.tick()).toEqual([]);
    expect(b.holds).toEqual(new Set(["ses_1"]));
  });

  test("a turn already running when the plugin (re)starts is armed by reconcile", () => {
    const b = brain();

    b.subscribe(phone);
    b.send({ type: "reconcile", at: 0, active: { ses_1: directory }, pending: [], held: [] });
    expect(b.holds).toEqual(new Set(["ses_1"]));
    b.send(ended("ses_1"));
    expect(b.tick().map((send) => send.payload.kind)).toEqual(["completed"]);
  });

  test("a missed ask is notified from the pending list, once", () => {
    const b = brain();
    const ask = { kind: "permission", requestID: "per_1", sessionID: "ses_1", directory } as const;

    b.subscribe(phone);
    b.send({ type: "reconcile", at: 0, active: {}, pending: [ask], held: [] });
    b.send({ type: "asked", ...ask });
    b.send({ type: "reconcile", at: 1, active: {}, pending: [ask], held: [...b.holds] });

    const sends = b.tick();

    expect(sends.map((send) => [send.payload.kind, send.urgency, send.ttl])).toEqual([
      ["permission", "high", 4 * 3600],
    ]);
  });

  test("an ask answered unobserved stops retrying; one asked after the snapshot is kept", () => {
    const b = brain();

    b.subscribe(phone);
    b.at(1_000).send({
      type: "asked",
      kind: "permission",
      requestID: "per_1",
      sessionID: "ses_1",
      directory,
    });
    b.at(9_000).send({
      type: "asked",
      kind: "question",
      requestID: "frm_2",
      sessionID: "ses_2",
      directory,
    });
    b.send({ type: "reconcile", at: 5_000, active: {}, pending: [], held: [...b.holds] });

    expect(outcomes(b.log)).toEqual(["cancelled"]);
    expect(b.holds).toEqual(new Set(["ses_2"]));
  });

  test("restart during a send counts the attempt and retries it: the push may arrive twice", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));
    expect(b.tick()).toHaveLength(1);

    // The store as persisted before the request started, decoded as the next boot reads it.
    const stored = Schema.decodeUnknownSync(Schema.fromJsonString(PushStore))(
      JSON.stringify(Schema.encodeSync(PushStore)(b.state.store)),
    );

    const next = brain(restore(stored, 4_000)).at(4_000);

    next.send({ type: "reconcile", at: 4_000, active: {}, pending: [], held: ["ses_1"] });
    expect(next.holds).toEqual(new Set(["ses_1"]));

    const [retry] = next.tick();

    expect(retry?.payload.kind).toBe("completed");
    expect(next.state.store.deliveries[0]?.attempts).toBe(2);
  });

  test("after a long sleep or outage a stale delivery is abandoned, not sent", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));

    const next = brain(restore(b.state.store, 3_600_000)).at(3_600_000);

    expect(next.tick()).toEqual([]);
    expect(outcomes(next.log)).toEqual(["abandoned"]);
  });

  test("reconcile renews wanted holds and releases strays left by an earlier instance", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));

    const { commands } = b.send({
      type: "reconcile",
      at: 0,
      active: { ses_1: directory },
      pending: [],
      held: ["ses_1", "ses_gone"],
    });

    expect(commands).toEqual([
      { type: "acquire", sessionID: "ses_1" },
      { type: "release", sessionID: "ses_gone" },
    ]);
  });
});

describe("bounded send and retry", () => {
  const pending = () => {
    const b = brain();

    b.subscribe(phone);
    b.send({ type: "asked", kind: "question", requestID: "frm_1", sessionID: "ses_1", directory });

    return b;
  };

  test("transient failures retry on the backoff schedule and give up within the deadline", () => {
    const b = pending();
    const sentAt: number[] = [];
    let now = 0;

    for (let i = 0; i < 1_000 && b.holds.size; i++) {
      b.at(now);

      for (const send of b.tick()) {
        sentAt.push(now);
        now += PushLimits.attemptTimeout;
        b.at(now).result(send, { error: "timeout" });
      }

      now += 1_000;
    }

    expect(sentAt.length).toBeLessThanOrEqual(PushLimits.maxAttempts);
    expect(sentAt.length).toBeGreaterThan(1);
    expect(outcomes(b.log)).toEqual(["abandoned"]);
    expect(b.holds.size).toBe(0);
    expect(now).toBeLessThanOrEqual(PushLimits.deadline + PushLimits.attemptTimeout + 1_000);
  });

  test("each retry waits at least its backoff; Retry-After is honoured up to a minute", () => {
    const b = pending();
    const [first] = b.tick();

    b.at(100).result(first!, { status: 503 });
    expect(b.at(2_099).tick()).toEqual([]);

    const [second] = b.at(2_100).tick();

    b.at(2_200).result(second!, { status: 429, retryAfter: 3_600 });
    expect(b.at(62_199).tick()).toEqual([]);
    expect(b.at(62_200).tick()).toHaveLength(1);
  });

  test("a gone subscription is deleted and stops receiving; others still deliver", () => {
    const b = brain();

    b.subscribe(phone);
    b.subscribe(laptop);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));

    const sends = b.tick();

    expect(sends).toHaveLength(2);
    b.result(sends[0]!, { status: 410 });
    expect(b.state.store.subscriptions.map((sub) => sub.signInId)).toEqual([laptop]);
    expect(b.holds).toEqual(new Set(["ses_1"]));
    b.result(sends[1]!, { status: 201 });
    expect(outcomes(b.log)).toEqual(["gone", "accepted"]);
    expect(b.holds.size).toBe(0);
  });

  test("a gone answer for a delivery settled meanwhile still removes the subscription", () => {
    const b = pending();
    const [send] = b.tick();

    b.send({ type: "answered", requestID: "frm_1" });
    b.result(send!, { status: 410 });
    expect(b.state.store.subscriptions).toEqual([]);
  });

  test("a permanent refusal is not retried and keeps the subscription", () => {
    const b = pending();
    const [send] = b.tick();

    b.result(send!, { status: 403 });
    expect(outcomes(b.log)).toEqual(["rejected"]);
    expect(b.state.store.subscriptions).toHaveLength(1);
    expect(b.at(120_000).tick()).toEqual([]);
  });

  test("an answer cancels a delivery waiting to retry", () => {
    const b = pending();
    const [send] = b.tick();

    b.result(send!, { status: 502 });
    b.send({ type: "answered", requestID: "frm_1" });
    expect(outcomes(b.log)).toEqual(["cancelled"]);
    expect(b.holds.size).toBe(0);
    expect(b.at(120_000).tick()).toEqual([]);
  });

  test("an answer while a send is in flight aborts it and releases the hold; the late result changes nothing", () => {
    const b = pending();
    const [send] = b.tick();

    expect(b.send({ type: "answered", requestID: "frm_1" }).commands).toEqual([
      { type: "persist" },
      { type: "abort", delivery: send!.delivery },
      { type: "settled", delivery: send!.delivery, outcome: "cancelled" },
      { type: "release", sessionID: "ses_1" },
    ]);
    expect(b.holds.size).toBe(0);

    const late = b.result(send!, { status: 201 });

    expect(late.commands).toEqual([]);
  });

  test("a newer notice aborts the older in-flight send and is stamped later, so a late arrival cannot replace it", () => {
    const b = pending();
    const [older] = b.tick();

    b.at(5_000).send(started("ses_1"));

    const { commands } = b.send(ended("ses_1"));

    expect(commands).toContainEqual({ type: "abort", delivery: older!.delivery });

    const [newer] = b.tick();

    expect(newer!.payload.at).toBeGreaterThan(older!.payload.at);
  });

  test("a restart during the last attempt abandons the delivery instead of sending a sixth", () => {
    const b = pending();
    let now = 0;

    for (let attempt = 1; attempt < PushLimits.maxAttempts; attempt++) {
      const [send] = b.at(now).tick();

      b.result(send!, { status: 500 });
      now += PushLimits.retryDelays[attempt - 1]!;
    }

    // The Retry-After cap stays inside the deadline, so the fifth attempt is due.
    expect(b.at(now).tick()).toHaveLength(1);

    const next = brain(restore(b.state.store, now + 1)).at(now + 1);

    expect(next.tick()).toEqual([]);
    expect(outcomes(next.log)).toEqual(["abandoned"]);
  });
});

describe("visible-Session suppression", () => {
  const ready = () => {
    const b = brain();

    b.subscribe(phone);
    b.subscribe(laptop);
    b.send(started("ses_1"));

    return b;
  };

  test("a fresh visible presence for the Session suppresses it on every device", () => {
    const b = ready();

    expect(
      b.send({ type: "presence", signInId: laptop, sessionID: "ses_1", visible: true }).reply,
    ).toEqual({ leaseSeconds: 45 });
    b.send(ended("ses_1"));
    expect(b.tick()).toEqual([]);
    expect(outcomes(b.log)).toEqual(["suppressed", "suppressed"]);
    expect(b.holds.size).toBe(0);
  });

  test("presence for another Session, a hidden report or an expired lease does not suppress", () => {
    for (const presence of [
      { sessionID: "ses_2", visible: true, at: 0 },
      { sessionID: "ses_1", visible: false, at: 0 },
      { sessionID: "ses_1", visible: true, at: -PushLimits.presenceLease },
    ]) {
      const b = ready();

      b.at(presence.at).send({ type: "presence", signInId: laptop, ...presence });
      b.at(0).send(ended("ses_1"));
      expect(b.tick(), JSON.stringify(presence)).toHaveLength(2);
    }
  });

  test("hiding after a visible report ends suppression at once", () => {
    const b = ready();

    b.send({ type: "presence", signInId: laptop, sessionID: "ses_1", visible: true });
    b.send({ type: "presence", signInId: laptop, sessionID: null, visible: false });
    b.send(ended("ses_1"));
    expect(b.tick()).toHaveLength(2);
  });

  test("presence is memory-only: after a restart nothing is suppressed", () => {
    const b = ready();

    b.send({ type: "presence", signInId: laptop, sessionID: "ses_1", visible: true });

    const next = brain(restore(b.state.store, 1_000)).at(1_000);

    next.send(ended("ses_1"));
    expect(next.tick()).toHaveLength(2);
  });
});

describe("subscription ownership", () => {
  test("an endpoint owned by another Sign-in is refused, never transferred", () => {
    const b = brain();

    b.subscribe(phone, "shared");
    expect(b.subscribe(laptop, "shared").reply).toEqual({ result: "owned-elsewhere" });
    expect(b.state.store.subscriptions.map((sub) => sub.signInId)).toEqual([phone]);
  });

  test("only the owning Sign-in can remove a subscription; others see not-found", () => {
    const b = brain();

    b.subscribe(phone);

    const endpoint = subscription(phone).endpoint;

    expect(b.send({ type: "unsubscribe", signInId: laptop, endpoint }).reply).toEqual({
      result: "not-found",
    });
    expect(b.send({ type: "unsubscribe", signInId: phone, endpoint }).reply).toEqual({
      result: "removed",
    });
    expect(b.state.store.subscriptions).toEqual([]);
  });

  test("a Sign-in has one subscription: a new endpoint replaces the old and its deliveries", () => {
    const b = brain();

    b.subscribe(phone, "old");
    b.send(started("ses_1"));
    b.send(ended("ses_1"));
    b.subscribe(phone, "new");

    expect(b.state.store.subscriptions.map((sub) => sub.subscription.endpoint)).toEqual([
      subscription("new").endpoint,
    ]);
    expect(outcomes(b.log)).toEqual(["superseded"]);
    expect(b.tick()).toEqual([]);
  });

  test("refreshing the same endpoint keeps pending deliveries", () => {
    const b = brain();

    b.subscribe(phone);
    b.send(started("ses_1"));
    b.send(ended("ses_1"));
    b.subscribe(phone);
    expect(b.tick()).toHaveLength(1);
  });

  test("subscriptions are capped per Brain", () => {
    const b = brain();

    for (let i = 0; i < PushLimits.maxSubscriptions; i++)
      b.subscribe(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);

    expect(b.subscribe(phone).reply).toEqual({ result: "full" });
  });

  test("expired and long-unrefreshed subscriptions are dropped at reconcile", () => {
    const b = brain();

    b.send({
      type: "subscribe",
      signInId: laptop,
      subscription: { ...subscription(laptop), expirationTime: 10_000 },
    });
    b.at(-PushLimits.staleAfter).subscribe(phone);
    b.at(10_000).send({ type: "reconcile", at: 10_000, active: {}, pending: [], held: [] });
    expect(b.state.store.subscriptions).toEqual([]);
  });
});

describe("interleavings", () => {
  const results: readonly SendResult[] = [
    { status: 201 },
    { status: 503 },
    { status: 410 },
    { error: "timeout" },
  ];

  test("in any order of events, results, reconciles and restarts, the push holds track exactly the armed turns and unsettled deliveries", () => {
    let seed = 44;

    const random = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

      return seed % n;
    };

    const pick = <A>(items: readonly A[]) => items[random(items.length)]!;

    for (let run = 0; run < 200; run++) {
      let b = brain();
      let now = 0;
      const inFlight: SendCommand[] = [];
      const session = () => pick(["ses_1", "ses_2"]);
      const signIn = () => pick([phone, laptop]);

      const actions: ReadonlyArray<() => void> = [
        () => b.subscribe(signIn()),
        () => b.send(started(session())),
        () => b.send(ended(session(), pick(["succeeded", "failed", "interrupted"] as const))),
        () =>
          b.send({
            type: "asked",
            kind: "permission",
            requestID: `per_${random(3)}`,
            sessionID: session(),
            directory,
          }),
        () => b.send({ type: "answered", requestID: `per_${random(3)}` }),
        () =>
          b.send({
            type: "presence",
            signInId: signIn(),
            sessionID: session(),
            visible: random(2) === 0,
          }),
        () => {
          const delivery = inFlight.splice(random(inFlight.length + 1), 1)[0];

          if (delivery) b.result(delivery, pick(results));
        },
        () =>
          b.send({
            type: "reconcile",
            at: now - random(1_000),
            active: random(2) ? { [session()]: directory } : {},
            pending: [],
            held: [...b.holds],
          }),
        () => {
          // Restart: holds survive as Sprite Tasks until expiry; in-flight results are lost.
          const holds = [...b.holds];

          b = brain(restore(b.state.store, now)).at(now);
          inFlight.length = 0;
          b.send({ type: "reconcile", at: now, active: {}, pending: [], held: holds });
        },
        () => inFlight.push(...b.tick()),
        () => inFlight.push(...b.tick()),
      ];

      for (let i = 0; i < 60; i++) {
        now += random(20_000);
        b.at(now);
        pick(actions)();

        const { store } = b.state;

        const wanted = new Set([
          ...store.armed.map((turn) => turn.sessionID),
          ...store.deliveries.map((delivery) => delivery.notice.sessionID),
        ]);

        expect(b.holds, `run ${run} step ${i}`).toEqual(wanted);

        for (const delivery of store.deliveries) {
          expect(delivery.attempts).toBeLessThanOrEqual(PushLimits.maxAttempts);
          expect(store.subscriptions.map((sub) => sub.subscription.endpoint)).toContain(
            delivery.endpoint,
          );
        }
      }
    }
  });
});
