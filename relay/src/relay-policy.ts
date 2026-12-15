import { Health, privateSpriteOrigin } from "@remote-opencode/contracts";
import type {
  Answer,
  HeaderList,
  PairingHandoff,
  ProxyDecision,
  ProxyRequestHead,
  ProxyResponse,
  TailnetIdentity,
} from "./types.ts";
import { Context, Effect, Option, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { AUTH_TOKEN_QUERY, openCodeSecret } from "./opencode-credential.ts";

/** What the relay needs to admit a caller and reach the Brain. */
export interface RelaySettings {
  /** The Brain's private Sprite URL; a request to it wakes a paused Brain. */
  readonly brainOrigin: URL;
  /** The Sprite bearer Fly's proxy requires: a child token with only `proxy` on the Brain. */
  readonly relayToken: Redacted.Redacted<string>;
  /** OpenCode's server password, which also signs pairing session tokens. */
  readonly password: Redacted.Redacted<string>;
  /** The Tailscale login of the one user whose devices get in. */
  readonly owner: string;
}

/** The relay's settings, or none when a binding is missing or malformed. */
export class RelayConfig extends Context.Service<RelayConfig, Option.Option<RelaySettings>>()(
  "@remote-opencode/RelayConfig",
) {}

/** The settings the relay reads from its environment (Fly App secrets and Machine env). */
export interface RelayBindings {
  readonly BRAIN_ORIGIN?: string;
  readonly BRAIN_RELAY_TOKEN?: string;
  readonly BRAIN_PASSWORD?: string;
  readonly TAILNET_OWNER?: string;
}

export const relaySettings = (env: RelayBindings): Option.Option<RelaySettings> => {
  const brainOrigin = privateSpriteOrigin(env.BRAIN_ORIGIN ?? "");

  if (!brainOrigin || !env.BRAIN_RELAY_TOKEN || !env.BRAIN_PASSWORD || !env.TAILNET_OWNER)
    return Option.none();

  return Option.some({
    brainOrigin,
    relayToken: Redacted.make(env.BRAIN_RELAY_TOKEN),
    password: Redacted.make(env.BRAIN_PASSWORD),
    owner: env.TAILNET_OWNER,
  });
};

/** OpenCode's own 401 body (`UnauthorizedError`), so the app treats a rejection as its own. */
export const OpenCodeUnauthorized = Schema.TaggedStruct("UnauthorizedError", {
  message: Schema.String,
});

const noStore = ["Cache-Control", "no-store"] as const;

const respond = (status: number, contentType: string, body: string): Answer => ({
  respond: { status, headers: [["Content-Type", contentType], noStore], body },
});

const text = (status: number, body: string) => respond(status, "text/plain", body);

/**
 * Requests OpenCode itself admits without its credential, because it validates their single-use
 * code or ticket (`authorizationLayer` in `@opencode/server` 2.4.3): pairing redemption, ticketed
 * PTY and client-MCP connections, and CORS preflights. The tailnet identity still applies.
 */
const credentialFree = (method: string, url: URL) =>
  method === "OPTIONS" ||
  (method === "GET" && /^\/auth\/connect\/[^/]+$/.test(url.pathname)) ||
  (url.searchParams.get("ticket") !== null &&
    /^\/api\/(pty\/[^/]+\/connect|experimental\/persistent-pty\/[^/]+\/connect|experimental\/client-mcp)$/.test(
      url.pathname,
    ));

/**
 * Where the owner's browser gets the app paired with a fresh code: a redirect into the phone app,
 * or a page with the link to paste into the desktop app.
 */
export const PAIR_PATH = "/pair";

/** The Brain's reply to `POST /api/pair` (OpenCode's pairing code, single use). */
const PairingCode = Schema.Struct({ code: Schema.NonEmptyString, expires_in: Schema.Number });

const decodePairingCode = Schema.decodeUnknownOption(Schema.fromJsonString(PairingCode));

/**
 * The OpenCode app's pairing deep link, which opens the app without a browser fetching (and so
 * spending) the code: `opencode-ios://pair?code=…&url=…`. The Android app registers the same
 * scheme (`OpenCodePairingLink.deepLinkURL` in anomalyco/opencode-android).
 */
export const pairingDeepLink = (origin: string, code: string) =>
  `opencode-ios://pair?code=${encodeURIComponent(code)}&url=${encodeURIComponent(origin)}&name=Brain`;

/**
 * The link the desktop app pairs from when it is pasted into Add server (`pairingLink` in
 * OpenCode's `servers/connect/pairing.ts`). The desktop app registers `opencode://` but handles
 * no pairing link on it, so this is the only way in.
 */
export const pairingConnectLink = (origin: string, code: string) =>
  new URL(`/auth/connect/${encodeURIComponent(code)}`, origin).href;

/**
 * Phones and old iPads go straight into the app. iPadOS Safari reports a Mac user agent, so an
 * iPad gets the page, which also offers the deep link.
 */
export const pairingHandoff = (userAgent: string | undefined): PairingHandoff =>
  /\b(iPhone|iPad|iPod|Android)\b/.test(userAgent ?? "") ? "app" : "page";

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ??
      character,
  );

/**
 * The page a desktop browser gets: the link as text to copy, never an `href` a click would follow
 * (a browser redeeming it spends the code on the web app), and the deep link for an iPad.
 */
export const pairingPage = (origin: string, code: string, expiresIn: number) => {
  const link = escapeHtml(pairingConnectLink(origin, code));
  const deepLink = escapeHtml(pairingDeepLink(origin, code));
  const minutes = Math.max(1, Math.round(expiresIn / 60));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Pair OpenCode</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; }
input { width: 100%; box-sizing: border-box; font: 14px ui-monospace, monospace; padding: .5rem; }
.row { display: flex; gap: .5rem; margin: 1rem 0; }
button, a.button { font: inherit; padding: .5rem 1rem; white-space: nowrap; }
</style>
</head>
<body>
<h1>Pair OpenCode</h1>
<p>In the OpenCode desktop app, choose <strong>Add server</strong> and paste this pairing link. It works once and expires in ${minutes} minutes.</p>
<div class="row"><input id="link" readonly value="${link}" aria-label="Pairing link"><button id="copy" type="button">Copy</button></div>
<p>On an iPad or phone, <a class="button" href="${deepLink}">open the OpenCode app</a> instead.</p>
<script>
const link = document.getElementById("link");
const copy = document.getElementById("copy");
link.addEventListener("focus", () => link.select());
copy.addEventListener("click", () =>
  navigator.clipboard.writeText(link.value).then(
    () => { copy.textContent = "Copied"; },
    () => { link.focus(); copy.textContent = "Copy the selected link"; },
  ),
);
</script>
</body>
</html>
`;
};

const pageHeaders: HeaderList = [
  ["Content-Type", "text/html; charset=utf-8"],
  noStore,
  [
    "Content-Security-Policy",
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  ],
  ["Referrer-Policy", "no-referrer"],
  ["X-Content-Type-Options", "nosniff"],
];

/**
 * The answer to a `pair` decision, from the Brain's reply: a redirect into the app or the desktop
 * page, or a 502 that quotes nothing the Brain said.
 */
export const pairingAnswer = Effect.fn("RelayPolicy.pairingAnswer")(function* (
  origin: string,
  handoff: PairingHandoff,
  status: number,
  body: string,
) {
  const pairing = status >= 200 && status < 300 ? decodePairingCode(body) : Option.none();

  if (Option.isNone(pairing)) {
    yield* Effect.logInfo("relay").pipe(
      Effect.annotateLogs({ route: `GET ${PAIR_PATH}`, outcome: "pairing-failed", status }),
    );

    return text(502, "Pairing failed");
  }

  if (handoff === "page") {
    const page: Answer = {
      respond: {
        status: 200,
        headers: pageHeaders,
        body: pairingPage(origin, pairing.value.code, pairing.value.expires_in),
      },
    };

    return page;
  }

  const redirect: ProxyResponse = {
    status: 302,
    headers: [["Location", pairingDeepLink(origin, pairing.value.code)], noStore],
    body: "",
  };

  const answer: Answer = { respond: redirect };

  return answer;
});

/** Forwarding, identity and caller credential headers never reach the Brain. */
const forwardedHeader = (name: string) =>
  !name.startsWith("cf-") &&
  !name.startsWith("tailscale-") &&
  !name.startsWith("x-forwarded-") &&
  !["authorization", "cookie", "forwarded", "host", "x-real-ip"].includes(name);

/** A log label that never carries a pairing code or a query (tickets, `auth_token`). */
export const routeLabel = (method: string, url: URL) =>
  `${method} ${url.pathname.replace(/^\/auth\/connect\/[^/]+$/, "/auth/connect/:code")}`;

/**
 * Only the owner's own devices. Serve gives tagged devices no identity, so they never match: they
 * belong to no user, whatever created them.
 */
const admitted = (who: TailnetIdentity | null, owner: string) =>
  who !== null && who.loginName === owner;

const healthBody = Schema.encodeEffect(Schema.fromJsonString(Health))({
  service: "relay",
  status: "ok",
});

const unauthorizedBody = Schema.encodeEffect(Schema.fromJsonString(OpenCodeUnauthorized))(
  OpenCodeUnauthorized.make({ message: "Authentication required" }),
);

/**
 * Decides one request that reached the tailnet node. The owner's devices get the node's health
 * without a credential; everything else needs the Brain password or a pairing session token
 * (except OpenCode's own single-use routes) and is forwarded to the Brain's Sprite URL with the
 * credential moved to `auth_token` and the Sprite bearer in `Authorization`. Nothing reaches the
 * Brain for a refused request.
 */
export const decide = Effect.fn("RelayPolicy.decide")(function* (
  head: ProxyRequestHead,
  who: TailnetIdentity | null,
) {
  const config = yield* RelayConfig;

  if (Option.isNone(config)) return text(503, "Relay unavailable");
  const settings = config.value;
  const url = new URL(head.url);
  const route = routeLabel(head.method, url);

  if (!admitted(who, settings.owner)) {
    yield* Effect.logInfo("relay").pipe(
      Effect.annotateLogs({ route, outcome: "tailnet-identity-rejected" }),
    );

    return text(401, "Unauthorized");
  }

  if (head.method === "GET" && url.pathname === "/api/healthz")
    return respond(200, "application/json", yield* Effect.orDie(healthBody));

  // The owner's identity is the whole check: the relay spends its own Brain password on the code.
  if (head.method === "GET" && url.pathname === PAIR_PATH) {
    const target = new URL("/api/pair", settings.brainOrigin);

    target.searchParams.set(
      AUTH_TOKEN_QUERY,
      Base64.encode(`opencode:${Redacted.value(settings.password)}`),
    );

    const pairing: ProxyDecision = {
      pair: {
        url: target.href,
        headers: [["Authorization", `Bearer ${Redacted.value(settings.relayToken)}`]],
        label: route,
        origin: url.origin,
        handoff: pairingHandoff(
          head.headers.find(([name]) => name.toLowerCase() === "user-agent")?.[1],
        ),
      },
    };

    return pairing;
  }

  const headers = new Headers(head.headers.map(([name, value]) => [name, value]));
  const secret = yield* openCodeSecret(new Request(url, { headers }), settings.password);

  if (Option.isNone(secret) && !credentialFree(head.method, url)) {
    yield* Effect.logInfo("relay").pipe(
      Effect.annotateLogs({ route, outcome: "credential-rejected" }),
    );

    return respond(401, "application/json", yield* Effect.orDie(unauthorizedBody));
  }

  // Set the path on the Brain's origin, never resolve it: `//host/...` resolves to another host.
  const target = new URL(settings.brainOrigin);

  target.pathname = url.pathname;
  target.search = url.search;
  target.searchParams.delete(AUTH_TOKEN_QUERY);

  if (Option.isSome(secret))
    target.searchParams.set(
      AUTH_TOKEN_QUERY,
      Base64.encode(`opencode:${Redacted.value(secret.value)}`),
    );

  const forwarded: HeaderList = [
    ...head.headers.filter(([name]) => forwardedHeader(name.toLowerCase())),
    ["Authorization", `Bearer ${Redacted.value(settings.relayToken)}`],
  ];

  const forward: ProxyDecision = {
    forward: { url: target.href, headers: forwarded, label: route },
  };

  return forward;
});
