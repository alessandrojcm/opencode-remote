import { privateSpriteOrigin } from "@remote-opencode/contracts";
import { Clock, Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { FetchHttpClient } from "effect/http";
import { AUTH_TOKEN_QUERY, openCodeSecret } from "./opencode-credential.ts";

export class GatewayError extends Schema.TaggedError<GatewayError>()("GatewayError", {
  status: Schema.Number,
}) {}

/** OpenCode's own 401 body (`UnauthorizedError`), so the app treats a rejection as its own. */
export const OpenCodeUnauthorized = Schema.TaggedStruct("UnauthorizedError", {
  message: Schema.String,
});

/** The request carries neither the Brain password nor a valid pairing session token. */
export class CredentialRejected extends Schema.TaggedError<CredentialRejected>()(
  "CredentialRejected",
  {},
) {}

export interface BrainConnection {
  /** The Brain's private Sprite URL; a request to it wakes a paused Brain. */
  readonly origin: string;
  /** The Sprite bearer Fly's proxy requires; it owns the `Authorization` header. */
  readonly token: Redacted.Redacted<string>;
  /** OpenCode's server password, which also signs pairing session tokens. */
  readonly password: Redacted.Redacted<string>;
}

export interface BrainRelayInterface {
  /**
   * Forwards one request, whose Access assertion the caller has verified, to the Brain: the
   * OpenCode credential moves to `auth_token` and the Sprite bearer is added. Bodies, responses
   * and WebSockets stream through; nothing is buffered or replayed.
   */
  readonly relay: (request: Request) => Effect.Effect<Response, GatewayError | CredentialRejected>;
}

const noStore = { "Cache-Control": "no-store" } as const;

/**
 * Requests OpenCode itself admits without its credential, because it validates their single-use
 * code or ticket (`authorizationLayer` in `@opencode/server` 2.4.3): pairing redemption, ticketed
 * PTY and client-MCP connections, and CORS preflights. Access still applies to all of them.
 */
const credentialFree = (request: Request, url: URL) =>
  request.method === "OPTIONS" ||
  (request.method === "GET" && /^\/auth\/connect\/[^/]+$/.test(url.pathname)) ||
  (url.searchParams.get("ticket") !== null &&
    /^\/api\/(pty\/[^/]+\/connect|experimental\/persistent-pty\/[^/]+\/connect|experimental\/client-mcp)$/.test(
      url.pathname,
    ));

/** Edge, cookie and caller credential headers never reach the Brain. */
const forwardedHeader = (name: string) =>
  !name.startsWith("cf-") &&
  !name.startsWith("x-forwarded-") &&
  !["authorization", "cookie", "host", "x-real-ip"].includes(name);

/** A log label that never carries a pairing code or a query (tickets, `auth_token`). */
const routeLabel = (url: URL) =>
  url.pathname.replace(/^\/auth\/connect\/[^/]+$/, "/auth/connect/:code");

export class BrainRelay extends Context.Service<BrainRelay, BrainRelayInterface>()(
  "@remote-opencode/BrainRelay",
) {
  /** Forwards through `FetchHttpClient.Fetch`: the platform `fetch`, or a test's. */
  static readonly layer = (connection: BrainConnection) =>
    Layer.effect(
      BrainRelay,
      Effect.gen(function* () {
        const fetch = yield* FetchHttpClient.Fetch;

        const forward = Effect.fn("BrainRelay.forward")(function* (
          request: Request,
          url: URL,
          secret: Option.Option<Redacted.Redacted<string>>,
        ) {
          const origin = privateSpriteOrigin(connection.origin);

          if (!origin) return yield* new GatewayError({ status: 503 });
          const target = new URL(url.pathname + url.search, origin);
          target.searchParams.delete(AUTH_TOKEN_QUERY);

          if (Option.isSome(secret))
            target.searchParams.set(
              AUTH_TOKEN_QUERY,
              Base64.encode(`opencode:${Redacted.value(secret.value)}`),
            );
          const headers = new Headers();

          for (const [name, value] of request.headers)
            if (forwardedHeader(name.toLowerCase())) headers.set(name, value);

          headers.set("Authorization", `Bearer ${Redacted.value(connection.token)}`);

          const upstream = yield* Effect.tryPromise({
            try: () =>
              fetch(target, {
                method: request.method,
                headers,
                body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
                redirect: "manual",
                signal: request.signal,
              }),
            // Never retain the error: it can name the authenticated URL.
            catch: () => new GatewayError({ status: 502 }),
          });

          if (upstream.status === 101) {
            if (!upstream.webSocket) return yield* new GatewayError({ status: 502 });

            return new Response(null, {
              status: 101,
              webSocket: upstream.webSocket,
              headers: noStore,
            });
          }

          const responseHeaders = new Headers(upstream.headers);
          responseHeaders.delete("Set-Cookie");
          responseHeaders.set("Cache-Control", "no-store");

          return new Response(upstream.body, {
            status: upstream.status,
            statusText: upstream.statusText,
            headers: responseHeaders,
          });
        });

        return BrainRelay.of({
          relay: Effect.fn("BrainRelay.relay")(function* (request) {
            const url = new URL(request.url);
            const started = yield* Clock.currentTimeMillis;
            const route = `${request.method} ${routeLabel(url)}`;
            const secret = yield* openCodeSecret(request, connection.password);

            if (Option.isNone(secret) && !credentialFree(request, url)) {
              yield* Effect.logInfo("relay").pipe(
                Effect.annotateLogs({ route, outcome: "credential-rejected" }),
              );

              return yield* new CredentialRejected();
            }

            return yield* forward(request, url, secret).pipe(
              Effect.tap((response) =>
                Clock.currentTimeMillis.pipe(
                  Effect.flatMap((now) =>
                    Effect.logInfo("relay").pipe(
                      Effect.annotateLogs({ route, status: response.status, ms: now - started }),
                    ),
                  ),
                ),
              ),
              Effect.tapError((error) =>
                Effect.logInfo("relay").pipe(
                  Effect.annotateLogs({ route, outcome: "upstream-failed", status: error.status }),
                ),
              ),
            );
          }),
        });
      }),
    );
}
