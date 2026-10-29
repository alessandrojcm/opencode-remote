import { Schema } from "effect";
import { expect, test } from "vite-plus/test";
import { BrainPushRpc, isPushEndpoint, PushPayload, PushSubscription } from "../src/index.ts";

test("only HTTPS endpoints on the known browser push services are accepted", () => {
  for (const endpoint of [
    "https://fcm.googleapis.com/fcm/send/dXl1:APA91b",
    "https://fcm.googleapis.com/wp/dXl1",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABl",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB",
    "https://web.push.apple.com/QGuV1mtb",
  ])
    expect(isPushEndpoint(endpoint), endpoint).toBe(true);

  for (const endpoint of [
    "http://fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com/",
    "https://fcm.googleapis.com.evil.test/fcm/send/x",
    "https://evilfcm.googleapis.com/fcm/send/x",
    "https://notify.windows.com.evil.test/w/",
    "https://user:pass@fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://fcm.googleapis.com/fcm/send/x#fragment",
    "https://169.254.169.254/latest/meta-data",
    "https://brain-1.sprites.app/api",
    `https://fcm.googleapis.com/${"a".repeat(2048)}`,
    "not a url",
  ])
    expect(isPushEndpoint(endpoint), endpoint).toBe(false);
});

const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/dXl1:APA91b",
  expirationTime: null,
  keys: {
    // 65-byte uncompressed P-256 point and 16-byte auth secret, base64url without padding.
    p256dh: `B${"A".repeat(86)}`,
    auth: "A".repeat(22),
  },
};

test("a subscription is the browser's PushSubscription JSON with well-formed keys", () => {
  const valid = Schema.is(PushSubscription);

  expect(valid(subscription)).toBe(true);
  expect(valid({ ...subscription, expirationTime: 1_800_000_000_000 })).toBe(true);
  expect(valid({ ...subscription, endpoint: "https://example.com/push" })).toBe(false);
  expect(valid({ ...subscription, keys: { ...subscription.keys, p256dh: "B" } })).toBe(false);
  expect(
    valid({ ...subscription, keys: { ...subscription.keys, p256dh: `C${"A".repeat(86)}` } }),
  ).toBe(false);
  expect(valid({ ...subscription, keys: { ...subscription.keys, auth: "A".repeat(21) } })).toBe(
    false,
  );
});

test("every brain.push method is keyed by a UUIDv4 Sign-in id", () => {
  const signInId = "0b0f3c0e-7c55-4a1b-9e4e-2f7a6d1f9b10";

  const subscribe = Schema.is(BrainPushRpc.methods.subscribe.input);
  const presence = Schema.is(BrainPushRpc.methods.presence.input);

  expect(subscribe({ signInId, subscription })).toBe(true);
  expect(subscribe({ signInId: "device-1", subscription })).toBe(false);
  expect(presence({ signInId, sessionID: "ses_1", visible: true })).toBe(true);
  expect(presence({ signInId, sessionID: null, visible: false })).toBe(true);
});

test("a push payload names a Session by canonical directory and ID, never by URL or token", () => {
  const valid = Schema.is(PushPayload);

  const payload = {
    v: 1,
    kind: "permission",
    directory: "/projects/owner/app",
    sessionID: "ses_1",
    project: "app",
    at: 1_800_000_000_000,
  } as const;

  expect(valid(payload)).toBe(true);
  expect(valid({ ...payload, directory: "/projects/../etc" })).toBe(false);
  expect(valid({ ...payload, sessionID: "../ses_1" })).toBe(false);
  expect(valid({ ...payload, kind: "message" })).toBe(false);
});
