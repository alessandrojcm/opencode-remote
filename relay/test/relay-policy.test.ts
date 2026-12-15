// Tests run Effects at the Vitest boundary (`Effect.runPromise`).
import type { ProxyDecision, ProxyRequestHead, TailnetIdentity } from "../src/types.ts";
import { Effect, Layer, Option } from "effect";
import { expect, test } from "vite-plus/test";
import {
  decide,
  OpenCodeUnauthorized,
  pairingAnswer,
  pairingConnectLink,
  pairingDeepLink,
  pairingHandoff,
  RelayConfig,
  relaySettings,
  routeLabel,
  type RelayBindings,
} from "../src/relay-policy.ts";

const bindings: RelayBindings = {
  BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
  BRAIN_RELAY_TOKEN: "proxy-only-relay-token",
  BRAIN_PASSWORD: "brain-password",
  TAILNET_OWNER: "owner@example.test",
};

const owner: TailnetIdentity = { loginName: "owner@example.test" };

const node = "https://opencode.tailnet.ts.net";

const iPhone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";

const basic = (secret: string, username = "opencode") => `Basic ${btoa(`${username}:${secret}`)}`;

const hmac = async (key: BufferSource, data: string) =>
  new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
      new TextEncoder().encode(data),
    ),
  );

/** OpenCode's session token construction (`ServerAuth.issueSession`, `@opencode/server` 2.4.3). */
const sessionToken = async (password: string, expires: number) => {
  const key = await hmac(new TextEncoder().encode(password), "opencode-session-v1");
  const signature = btoa(String.fromCharCode(...(await hmac(key, String(expires)))));

  return `${expires}.${signature.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
};

const inAMonth = () => Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;

const run = (
  path: string,
  init: { method?: string; headers?: Array<[string, string]> } = {},
  who: TailnetIdentity | null = owner,
  env: RelayBindings = bindings,
) => {
  const head: ProxyRequestHead = {
    method: init.method ?? "GET",
    url: `${node}${path}`,
    headers: init.headers ?? [],
  };

  return Effect.runPromise(
    decide(head, who).pipe(Effect.provide(Layer.succeed(RelayConfig, relaySettings(env)))),
  );
};

const forwarded = (decision: ProxyDecision) => {
  if (!("forward" in decision))
    throw new Error(`expected a forward, got ${JSON.stringify(decision)}`);

  return decision.forward;
};

const responded = (decision: ProxyDecision) => {
  if (!("respond" in decision)) throw new Error(`expected a response, got a forward`);

  return decision.respond;
};

const header = (list: ReadonlyArray<readonly [string, string]>, name: string) =>
  list.flatMap(([key, value]) => (key.toLowerCase() === name ? [value] : []));

test("only the owner's untagged devices get in; nothing else reaches the Brain", async () => {
  const strangers: Array<TailnetIdentity | null> = [
    null,
    { ...owner, loginName: "someone@example.test" },
  ];

  for (const who of strangers)
    for (const path of ["/", "/api/healthz", "/api/event", "/auth/connect/code", "/pair"]) {
      const decision = responded(
        await run(path, { headers: [["Authorization", basic("brain-password")]] }, who),
      );

      expect(decision.status, `${path} ${JSON.stringify(who)}`).toBe(401);
      expect(decision.headers).toContainEqual(["Cache-Control", "no-store"]);
    }
});

test("missing or malformed bindings make the relay unavailable rather than open", async () => {
  for (const missing of ["BRAIN_ORIGIN", "BRAIN_RELAY_TOKEN", "BRAIN_PASSWORD", "TAILNET_OWNER"])
    expect(
      responded(await run("/api/info", {}, owner, { ...bindings, [missing]: "" })).status,
    ).toBe(503);

  expect(
    Option.isNone(relaySettings({ ...bindings, BRAIN_ORIGIN: "https://evil.example.test" })),
  ).toBe(true);
});

test("the node answers its own health check without a credential or the Brain", async () => {
  const health = responded(await run("/api/healthz"));

  expect(health.status).toBe(200);
  expect(JSON.parse(String(health.body))).toEqual({ service: "relay", status: "ok" });
});

test("the owner's /pair asks the Brain for a code with the relay's own password", async () => {
  const decision = await run("/pair");

  if (!("pair" in decision)) throw new Error(`expected a pairing, got ${JSON.stringify(decision)}`);
  const target = new URL(decision.pair.url);

  expect(target.origin).toBe("https://brain-fixture.sprites.app");
  expect(target.pathname).toBe("/api/pair");
  expect(target.searchParams.get("auth_token")).toBe(btoa("opencode:brain-password"));
  expect(decision.pair.headers).toEqual([["Authorization", "Bearer proxy-only-relay-token"]]);
  expect(decision.pair.origin).toBe(node);
  expect(decision.pair.label).toBe("GET /pair");
  expect(decision.pair.handoff).toBe("page");

  const phone = await run("/pair", { headers: [["User-Agent", iPhone]] });

  if (!("pair" in phone)) throw new Error(`expected a pairing, got ${JSON.stringify(phone)}`);
  expect(phone.pair.handoff).toBe("app");

  // Only a plain GET pairs; anything else under the path is the Brain's, behind the credential.
  expect(responded(await run("/pair", { method: "POST" })).status).toBe(401);
  expect(responded(await run("/pair/extra")).status).toBe(401);
});

test("phones go into the app; desktops, and iPads reporting a Mac, get the page", () => {
  for (const agent of [
    iPhone,
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
    "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1",
  ])
    expect(pairingHandoff(agent), agent).toBe("app");

  for (const agent of [
    undefined,
    "",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  ])
    expect(pairingHandoff(agent), String(agent)).toBe("page");
});

test("a desktop gets a page with the link to paste, never as an href, and the deep link", async () => {
  const page = await Effect.runPromise(
    pairingAnswer(node, "page", 200, JSON.stringify({ code: "abc_DEF-123", expires_in: 300 })),
  ).then((decision) => decision.respond);

  expect(page.status).toBe(200);
  expect(header(page.headers, "content-type")).toEqual(["text/html; charset=utf-8"]);
  expect(page.headers).toContainEqual(["Cache-Control", "no-store"]);
  expect(header(page.headers, "content-security-policy")[0]).toContain("default-src 'none'");
  expect(header(page.headers, "location")).toEqual([]);

  const link = pairingConnectLink(node, "abc_DEF-123");

  expect(link).toBe(`${node}/auth/connect/abc_DEF-123`);
  expect(page.body).toContain(`value="${link}"`);
  expect(page.body).not.toContain(`href="${link}"`);
  expect(page.body).toContain(
    `href="${pairingDeepLink(node, "abc_DEF-123").replaceAll("&", "&amp;")}"`,
  );
  expect(page.body).toContain("expires in 5 minutes");

  // Whatever the Brain calls a code reaches the page only escaped.
  const hostile = await Effect.runPromise(
    pairingAnswer(
      node,
      "page",
      200,
      JSON.stringify({ code: `"'><script>alert(1)</script>`, expires_in: 300 }),
    ),
  ).then((decision) => decision.respond);

  expect(hostile.body).not.toContain("<script>alert(1)");
  expect(hostile.body).not.toMatch(/value="[^"]*"'>/);
});

test("a pairing code becomes a redirect into the app; anything else is a bare 502", async () => {
  const answer = (status: number, body: string) =>
    Effect.runPromise(pairingAnswer(node, "app", status, body)).then(
      (decision) => decision.respond,
    );

  const redirect = await answer(200, JSON.stringify({ code: "abc_DEF-123", expires_in: 300 }));

  expect(redirect.status).toBe(302);
  expect(redirect.headers).toContainEqual(["Cache-Control", "no-store"]);
  expect(header(redirect.headers, "location")).toEqual([pairingDeepLink(node, "abc_DEF-123")]);

  const link = new URL(pairingDeepLink(node, "a&b=c"));

  expect(link.protocol).toBe("opencode-ios:");
  expect(link.host).toBe("pair");
  expect(link.searchParams.get("code")).toBe("a&b=c");
  expect(link.searchParams.getAll("url")).toEqual([node]);

  for (const [status, body] of [
    [401, '{"_tag":"UnauthorizedError","message":"secret detail"}'],
    [200, "not json"],
    [200, JSON.stringify({ code: "", expires_in: 300 })],
    [200, JSON.stringify({ expires_in: 300 })],
  ] as const) {
    const failed = await answer(status, body);

    expect(failed.status).toBe(502);
    expect(failed.body).toBe("Pairing failed");
  }
});

test("a request without OpenCode's credential gets OpenCode's own 401", async () => {
  for (const headers of [
    [],
    [["Authorization", basic("wrong")]],
    [["Authorization", basic("brain-password", "admin")]],
    [["Authorization", "Bearer brain-password"]],
  ] satisfies Array<Array<[string, string]>>) {
    const decision = responded(await run("/api/session", { headers }));

    expect(decision.status).toBe(401);
    expect(JSON.parse(String(decision.body))).toEqual(
      OpenCodeUnauthorized.make({ message: "Authentication required" }),
    );
  }

  const expired = await sessionToken("brain-password", Math.floor(Date.now() / 1000) - 60);

  expect(
    responded(await run("/api/session", { headers: [["Authorization", basic(expired)]] })).status,
  ).toBe(401);
});

test("the password or a session token is moved to auth_token, with the Sprite bearer added", async () => {
  const token = await sessionToken("brain-password", inAMonth());

  for (const secret of ["brain-password", token]) {
    const forward = forwarded(
      await run("/api/session?directory=%2Fsrv%2Fx", {
        headers: [
          ["Authorization", basic(secret)],
          ["Cookie", "session=1"],
          ["Accept", "text/event-stream"],
          ["X-Forwarded-For", "100.64.0.2"],
          ["Cf-Connecting-Ip", "100.64.0.2"],
          ["Tailscale-User-Login", "owner@example.test"],
          ["Tailscale-User-Name", "Owner"],
        ],
      }),
    );

    const url = new URL(forward.url);

    expect(url.origin).toBe("https://brain-fixture.sprites.app");
    expect(url.pathname).toBe("/api/session");
    expect(url.searchParams.get("directory")).toBe("/srv/x");
    expect(url.searchParams.getAll("auth_token")).toEqual([btoa(`opencode:${secret}`)]);
    expect(header(forward.headers, "authorization")).toEqual(["Bearer proxy-only-relay-token"]);
    expect(header(forward.headers, "accept")).toEqual(["text/event-stream"]);
    expect(header(forward.headers, "cookie")).toEqual([]);
    expect(header(forward.headers, "x-forwarded-for")).toEqual([]);
    expect(header(forward.headers, "cf-connecting-ip")).toEqual([]);
    expect(header(forward.headers, "tailscale-user-login")).toEqual([]);
    expect(header(forward.headers, "tailscale-user-name")).toEqual([]);
  }
});

test("a valid auth_token query wins over Basic, as in OpenCode", async () => {
  const forward = forwarded(
    await run(`/api/event?auth_token=${encodeURIComponent(btoa("opencode:brain-password"))}`, {
      headers: [["Authorization", basic("wrong")]],
    }),
  );

  expect(new URL(forward.url).searchParams.get("auth_token")).toBe(btoa("opencode:brain-password"));
});

test("OpenCode's single-use routes pass without the credential, and carry none", async () => {
  for (const [method, path] of [
    ["GET", "/auth/connect/pairing-code"],
    ["GET", "/api/pty/pty_one/connect?ticket=t"],
    ["GET", "/api/experimental/persistent-pty/p/connect?ticket=t"],
    ["GET", "/api/experimental/client-mcp?ticket=t"],
    ["OPTIONS", "/api/session"],
  ] as const) {
    const forward = forwarded(
      await run(path, {
        method,
        headers: [
          ["Upgrade", "websocket"],
          ["Connection", "Upgrade"],
        ],
      }),
    );

    expect(new URL(forward.url).searchParams.has("auth_token"), path).toBe(false);
    expect(header(forward.headers, "authorization")).toEqual(["Bearer proxy-only-relay-token"]);
    expect(header(forward.headers, "upgrade")).toEqual(["websocket"]);
  }

  // A ticket outside those routes, or a pairing code on another method, still needs the credential.
  expect(responded(await run("/api/session?ticket=t")).status).toBe(401);
  expect(responded(await run("/auth/connect/code", { method: "POST" })).status).toBe(401);
});

test("a path starting with // stays on the Brain instead of naming another host", async () => {
  for (const [method, headers] of [
    ["OPTIONS", []],
    ["GET", [["Authorization", basic("brain-password")]]],
  ] satisfies Array<[string, Array<[string, string]>]>) {
    for (const path of [
      "//attacker.example/x",
      "//",
      "///attacker.example",
      "/\\attacker.example",
    ]) {
      const target = new URL(forwarded(await run(path, { method, headers })).url);

      expect(target.origin, `${method} ${path}`).toBe("https://brain-fixture.sprites.app");
    }
  }
});

test("log labels never carry a pairing code or a query", () => {
  expect(routeLabel("GET", new URL(`${node}/auth/connect/secret-code?x=1`))).toBe(
    "GET /auth/connect/:code",
  );
  expect(routeLabel("GET", new URL(`${node}/api/pty/p/connect?ticket=t&auth_token=a`))).toBe(
    "GET /api/pty/p/connect",
  );
});
