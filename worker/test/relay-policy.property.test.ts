// Property tests for the relay's forwarding contract; Effects run at the Vitest boundary.
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import type { ProxyRequestHead, TailnetPeer } from "@remote-opencode/tailnet";
import { Effect, Layer } from "effect";
import { expect } from "vite-plus/test";
import { decide, RelayConfig, relaySettings } from "../src/relay-policy.ts";

const brain = "https://brain-fixture.sprites.app";
const relayToken = "proxy-only-relay-token";
const password = "brain-password";

const config = Layer.succeed(
  RelayConfig,
  relaySettings({
    BRAIN_ORIGIN: brain,
    BRAIN_RELAY_TOKEN: relayToken,
    BRAIN_PASSWORD: password,
    TAILNET_OWNER: "owner@example.test",
  }),
);

const owner: TailnetPeer = {
  addr: "100.64.0.2:51234",
  loginName: "owner@example.test",
  displayName: "Owner",
  nodeName: "owners-phone.tailnet.ts.net",
  tags: null,
};

// Small pieces so `//`, `..`, `\`, `@` and encoded slashes meet often.
const segment = gen.constantFrom(
  "",
  "api",
  "session",
  "evil.example",
  "..",
  ".",
  "@x",
  "%2F",
  "\\",
);

const path = gen
  .array(segment, { minLength: 1, maxLength: 4 })
  .map((parts) => "/" + parts.join("/"));

const query = gen.constantFrom("", "?a=1", "?ticket=t", "?auth_token=bogus", "?x=//evil.example");
const method = gen.constantFrom("GET", "POST", "OPTIONS", "DELETE");

const callerHeaders = gen.array(
  gen.tuple(
    gen.constantFrom(
      "Authorization",
      "authorization",
      "Cookie",
      "Host",
      "X-Forwarded-For",
      "CF-Ray",
      "Accept",
    ),
    gen.constantFrom(`Basic ${btoa(`opencode:${password}`)}`, "Bearer stolen", "v"),
  ),
  { maxLength: 3 },
);

// Most requests carry the password, so the forwarding path gets most of the runs.
const credential = gen.oneOf(
  gen.constantFrom<ReadonlyArray<[string, string]>>([
    ["Authorization", `Basic ${btoa(`opencode:${password}`)}`],
  ]),
  gen.constantFrom<ReadonlyArray<[string, string]>>([
    ["authorization", `basic ${btoa(`opencode:${password}`)}`],
  ]),
  gen.constantFrom<ReadonlyArray<[string, string]>>([]),
);

propTest(
  "a forwarded request goes only to the Brain, with only the relay's bearer",
  property(
    method,
    path,
    query,
    credential,
    callerHeaders,
    async (verb, pathname, search, auth, extra, cx) => {
      const headers = [...auth, ...extra];

      const head: ProxyRequestHead = {
        method: verb,
        url: `https://opencode.tailnet.ts.net${pathname}${search}`,
        headers,
      };

      const decision = await Effect.runPromise(decide(head, owner).pipe(Effect.provide(config)));

      if (!("forward" in decision)) {
        cx.collect("refused");

        return;
      }

      cx.collect("forwarded");
      const target = new URL(decision.forward.url);

      const authorization = decision.forward.headers.filter(
        ([name]) => name.toLowerCase() === "authorization",
      );

      expect(target.origin, "target-is-brain").toBe(brain);
      expect(authorization, "only-relay-bearer").toEqual([
        ["Authorization", `Bearer ${relayToken}`],
      ]);
      expect(
        decision.forward.headers.some(([name]) => /^(cookie|host|x-forwarded-|cf-)/i.test(name)),
        "no-caller-forwarding-headers",
      ).toBe(false);
    },
  ),
);
