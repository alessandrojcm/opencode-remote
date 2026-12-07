import { Clock, Context, Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, expect, test } from "vite-plus/test";
import { WorkerEnv, handler } from "../src/index.ts";

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

const audience = "remote-opencode-production";
let current: KeyPair;
let rotated: KeyPair;

beforeAll(async () => {
  current = await generateKeyPair("RS256");
  rotated = await generateKeyPair("RS256");
});

const publicKey = async (pair: KeyPair, kid: string) => ({
  ...(await exportJWK(pair.publicKey)),
  kid,
  alg: "RS256",
});

const sign = (pair: KeyPair, kid: string, issuer: string) =>
  new SignJWT({ email: "owner@example.test" })
    .setProtectedHeader({ alg: "RS256", kid })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject("owner")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(pair.privateKey);

/** Wall-clock time the Worker's Effect runtime reads; the JWT library keeps real time for `exp`. */
const manualClock = () => {
  const real = Clock.Clock.defaultValue();
  let offset = 0;

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe() + offset,
    currentTimeMillis: Effect.sync(() => real.currentTimeMillisUnsafe() + offset),
    currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe() + BigInt(offset) * 1_000_000n,
    currentTimeNanos: Effect.sync(
      () => real.currentTimeNanosUnsafe() + BigInt(offset) * 1_000_000n,
    ),
    monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: real.monotonicTimeNanos,
    sleep: (duration) => real.sleep(duration),
  };

  return { clock, advance: (millis: number) => (offset += millis) };
};

/** One production Access team: its certificate endpoint and separate Worker requests to it. */
const team = (name: string, time = manualClock()) => {
  const issuer = `https://${name}.cloudflareaccess.com`;
  const fetches: string[] = [];
  let published: unknown[] = [];
  const keys = () => Response.json({ keys: published });
  let respond = (_signal: AbortSignal | null) => Promise.resolve(keys());

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = new Request(input, init);
    fetches.push(call.url);
    expect(call.redirect).toBe("manual");

    return respond(call.signal);
  };

  // SAFETY: health requests read only the JWT bindings, never the Brain ones.
  const env = {
    GATEWAY_MODE: "production",
    ACCESS_TEAM_DOMAIN: issuer,
    ACCESS_AUDIENCE: audience,
  } as Env;

  return {
    issuer,
    fetches,
    advance: time.advance,
    keys,
    /** Answers the next certificate fetches with `responder` (it sees that request's signal). */
    respondWith: (responder: (signal: AbortSignal | null) => Promise<Response>) => {
      respond = responder;
    },
    publish: async (...keys: Array<[KeyPair, string]>) => {
      published = await Promise.all(keys.map(([pair, kid]) => publicKey(pair, kid)));
    },
    healthz: async (assertion: string, signal?: AbortSignal) =>
      (
        await handler(
          new Request("https://opencode.example.test/api/healthz", {
            headers: { "Cf-Access-Jwt-Assertion": assertion },
            signal,
          }),
          Context.make(WorkerEnv, env).pipe(
            Context.add(FetchHttpClient.Fetch, fetch),
            Context.add(Clock.Clock, time.clock),
          ),
        )
      ).status,
  };
};

test("separate Worker requests reuse one fetch of the team's public keys while it is fresh", async () => {
  const access = team("team-reuse");
  await access.publish([current, "current"]);

  for (let index = 0; index < 3; index++)
    expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);

  expect(access.fetches).toEqual([`${access.issuer}/cdn-cgi/access/certs`]);
  expect(await access.healthz("forged")).toBe(401);
  expect(access.fetches).toHaveLength(1);
});

test("stale public keys are fetched again before verifying", async () => {
  const access = team("team-stale");
  await access.publish([current, "current"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);

  access.advance(2 * 60 * 60 * 1000);
  await access.publish([rotated, "rotated"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(401);
  expect(access.fetches).toHaveLength(2);
});

test("an unknown key ID refreshes the cached keys once, so Access key rotation is accepted", async () => {
  const access = team("team-rotation");
  await access.publish([current, "current"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);

  access.advance(5 * 60 * 1000);
  await access.publish([current, "current"], [rotated, "rotated"]);
  expect(await access.healthz(await sign(rotated, "rotated", access.issuer))).toBe(200);
  expect(await access.healthz(await sign(rotated, "rotated", access.issuer))).toBe(200);
  expect(access.fetches).toHaveLength(2);

  // A key that is still unknown right after a refresh does not trigger another fetch.
  expect(await access.healthz(await sign(rotated, "unpublished", access.issuer))).toBe(401);
  expect(access.fetches).toHaveLength(2);
});

test("a failed key fetch fails closed and is not cached", async () => {
  const access = team("team-unavailable");
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(503);
  await access.publish([current, "current"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);
  expect(access.fetches).toHaveLength(2);
});

test("each configured Access team has its own keys", async () => {
  const one = team("team-one");
  const two = team("team-two");
  await one.publish([current, "shared-kid"]);
  await two.publish([rotated, "shared-kid"]);

  expect(await one.healthz(await sign(current, "shared-kid", one.issuer))).toBe(200);
  expect(await two.healthz(await sign(rotated, "shared-kid", two.issuer))).toBe(200);
  expect(await two.healthz(await sign(current, "shared-kid", two.issuer))).toBe(401);
  expect(one.fetches).toHaveLength(1);
  expect(two.fetches).toHaveLength(1);
});

/** A promise and its resolver, so a test controls when a fake Access response arrives. */
const gate = () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));

  return { open, opened };
};

const until = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 5));

  expect(condition()).toBe(true);
};

test("simultaneous cold misses each fetch in their own request; later requests reuse the result", async () => {
  const access = team("team-cold");
  await access.publish([current, "current"]);
  const release = gate();
  access.respondWith(async () => (await release.opened, access.keys()));
  const token = await sign(current, "current", access.issuer);
  const statuses = Promise.all([1, 2, 3].map(() => access.healthz(token)));
  await until(() => access.fetches.length === 3);
  release.open();

  expect(await statuses).toEqual([200, 200, 200]);
  expect(await access.healthz(token)).toBe(200);
  expect(access.fetches).toHaveLength(3);
});

test("a burst of tokens signed by a rotated key refreshes the keys once and every request succeeds", async () => {
  const access = team("team-burst");
  await access.publish([current, "current"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);

  access.advance(5 * 60 * 1000);
  await access.publish([current, "current"], [rotated, "rotated"]);
  const release = gate();
  access.respondWith(async () => (await release.opened, access.keys()));
  const token = await sign(rotated, "rotated", access.issuer);
  const statuses = Promise.all([1, 2, 3, 4, 5].map(() => access.healthz(token)));
  await until(() => access.fetches.length >= 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  release.open();

  expect(await statuses).toEqual([200, 200, 200, 200, 200]);
  expect(access.fetches).toHaveLength(2);
});

test("a failed refresh fails every waiting request closed promptly and is retried only after the cooldown", async () => {
  const access = team("team-refresh-failure");
  await access.publish([current, "current"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);

  access.advance(5 * 60 * 1000);
  await access.publish([current, "current"], [rotated, "rotated"]);
  const release = gate();
  access.respondWith(async () => (await release.opened, new Response("down", { status: 500 })));
  const token = await sign(rotated, "rotated", access.issuer);
  const statuses = Promise.all([1, 2, 3].map(() => access.healthz(token)));
  await until(() => access.fetches.length >= 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  release.open();

  expect(await statuses).toEqual([503, 503, 503]);
  expect(await access.healthz(token)).toBe(503);
  expect(access.fetches).toHaveLength(2);

  access.advance(61 * 1000);
  access.respondWith(() => Promise.resolve(access.keys()));
  expect(await access.healthz(token)).toBe(200);
  expect(access.fetches).toHaveLength(3);
});

test("a cancelled refreshing request does not strand the requests waiting for its keys", async () => {
  const access = team("team-refresh-cancelled");
  await access.publish([current, "current"]);
  expect(await access.healthz(await sign(current, "current", access.issuer))).toBe(200);

  access.advance(5 * 60 * 1000);
  await access.publish([current, "current"], [rotated, "rotated"]);

  // The first refresh hangs until its own request is aborted; later fetches answer at once.
  access.respondWith(
    (signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
  );

  const token = await sign(rotated, "rotated", access.issuer);
  const abort = new AbortController();
  void access.healthz(token, abort.signal).catch(() => 0);
  await until(() => access.fetches.length === 2);
  access.respondWith(() => Promise.resolve(access.keys()));
  const waiting = Promise.all([1, 2].map(() => access.healthz(token)));
  await new Promise((resolve) => setTimeout(resolve, 50));
  abort.abort();

  expect(await waiting).toEqual([200, 200]);
  expect(access.fetches).toHaveLength(3);
});
