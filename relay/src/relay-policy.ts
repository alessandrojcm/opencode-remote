import { Health, privateSpriteOrigin } from "@remote-opencode/contracts";
import type { HeaderList, ProxyDecision, ProxyRequestHead, TailnetIdentity } from "./types.ts";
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

const respond = (status: number, contentType: string, body: string): ProxyDecision => ({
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

  return { forward: { url: target.href, headers: forwarded, label: route } };
});
