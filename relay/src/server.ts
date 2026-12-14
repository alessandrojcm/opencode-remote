// effect-boundary: a streaming reverse proxy that splices upgraded sockets, on node:http
import * as http from "node:http";
// effect-boundary: the proxy's upstream connections to the Brain, on node:https
import * as https from "node:https";
import type { Duplex } from "node:stream";
import { Effect, Layer, Option, Schema } from "effect";
import { decide, RelayConfig, type RelaySettings } from "./relay-policy.ts";
import type { HeaderList, ProxyDecision, TailnetIdentity } from "./types.ts";

/**
 * The relay behind `tailscale serve` (ADR 0007): Serve terminates HTTPS on the node's MagicDNS name
 * and forwards here, on localhost only, with the caller's identity in `Tailscale-User-Login`. Serve
 * strips that header from what clients send, and sets it only for user devices, so it can be
 * trusted only because nothing but Serve can reach this port.
 */
export interface RelayServerOptions {
  readonly settings: Option.Option<RelaySettings>;
  readonly log: (line: string) => void;
  /** Tests only: open upstream connections here instead of at the target's host, over HTTP. */
  readonly upstream?: { readonly hostname: string; readonly port: number };
}

const IDENTITY_HEADER = "tailscale-user-login";

/** One non-empty login: Node joins a repeated header into an array, which is no identity. */
const decodeLogin = Schema.decodeUnknownOption(Schema.NonEmptyString);

// Hop-by-hop headers are the proxy's to manage, whatever `decide` returns.
const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The caller's identity, from Serve's header; absent for tagged devices and anything else. */
export const identityOf = (headers: http.IncomingHttpHeaders): TailnetIdentity | null =>
  Option.getOrNull(
    Option.map(decodeLogin(headers[IDENTITY_HEADER]), (loginName) => ({ loginName })),
  );

const headerPairs = (raw: readonly string[]): Array<[string, string]> => {
  const pairs: Array<[string, string]> = [];

  for (let index = 0; index + 1 < raw.length; index += 2)
    pairs.push([raw[index]!, raw[index + 1]!]);

  return pairs;
};

const endToEnd = (headers: HeaderList): Array<[string, string]> =>
  headers
    .filter(([name]) => !hopByHop.has(name.toLowerCase()))
    .map(([name, value]) => [name, value]);

/** Upstream response headers as sent on: no cookies, never cached, hop-by-hop ones dropped. */
const responseHeaders = (raw: readonly string[]): Array<[string, string]> => [
  ...headerPairs(raw).filter(([name]) => {
    const lower = name.toLowerCase();

    return !hopByHop.has(lower) && lower !== "set-cookie" && lower !== "cache-control";
  }),
  ["Cache-Control", "no-store"],
];

const rawResponse = (status: number, message: string, headers: HeaderList, body = "") =>
  `HTTP/1.1 ${status} ${message}\r\n${headers.map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n${body}`;

// effect-boundary: node:http request and upgrade callbacks around the Effect policy
export const createRelayServer = (options: RelayServerOptions) => {
  const config = Layer.succeed(RelayConfig, options.settings);
  const agent = new https.Agent({ keepAlive: true, maxSockets: 32 });

  const decideRequest = (request: http.IncomingMessage): Promise<ProxyDecision> =>
    Effect.runPromise(
      decide(
        {
          method: request.method ?? "GET",
          url: `https://${request.headers.host ?? "relay.invalid"}${request.url ?? "/"}`,
          headers: headerPairs(request.rawHeaders),
        },
        identityOf(request.headers),
      ).pipe(Effect.provide(config)),
    );

  /** Opens the upstream request: HTTPS to the Brain, or the test upstream over HTTP. */
  const upstreamRequest = (target: URL, method: string, headers: Array<[string, string]>) => {
    // Node takes a flat [name, value, ...] list, which keeps repeated headers apart.
    const outgoing = [...headers, ["Host", target.host]].flat();

    if (options.upstream)
      return http.request({
        hostname: options.upstream.hostname,
        port: options.upstream.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: outgoing,
      });

    return https.request(target, { method, headers: outgoing, agent });
  };

  const fail = (response: http.ServerResponse, status: number, message: string) => {
    if (response.headersSent) return response.destroy();
    response.writeHead(status, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    response.end(message);
  };

  const onRequest = async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const started = Date.now();
    let decision: ProxyDecision;

    try {
      decision = await decideRequest(request);
    } catch {
      // Not the error itself: it can quote the request URL, credential included.
      options.log("proxy: decide failed");

      return fail(response, 500, "Relay error");
    }

    if ("respond" in decision) {
      response.writeHead(
        decision.respond.status,
        decision.respond.headers.map(([n, v]) => [n, v]).flat(),
      );
      response.end(decision.respond.body);

      return;
    }

    const { forward } = decision;

    const upstream = upstreamRequest(
      new URL(forward.url),
      request.method ?? "GET",
      endToEnd(forward.headers),
    );

    upstream.on("response", (reply) => {
      response.writeHead(reply.statusCode ?? 502, responseHeaders(reply.rawHeaders).flat());
      response.flushHeaders();
      reply.pipe(response);
      reply.on("end", () =>
        options.log(`proxy: ${forward.label} ${reply.statusCode} ${Date.now() - started}ms`),
      );
    });
    // Errors can carry the upstream URL, and with it the credential.
    upstream.on("error", () => {
      options.log(`proxy: ${forward.label} 502 ${Date.now() - started}ms`);
      fail(response, 502, "Brain unavailable");
    });
    response.on("close", () => {
      if (!response.writableFinished) upstream.destroy();
    });
    request.pipe(upstream);
  };

  const onUpgrade = async (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const started = Date.now();
    socket.on("error", () => socket.destroy());
    let decision: ProxyDecision;

    try {
      decision = await decideRequest(request);
    } catch {
      options.log("proxy: decide failed");
      socket.end(
        rawResponse(500, "Internal Server Error", [["Cache-Control", "no-store"]], "Relay error"),
      );

      return;
    }

    if ("respond" in decision) {
      const { status, headers, body } = decision.respond;
      socket.end(
        rawResponse(
          status,
          http.STATUS_CODES[status] ?? "",
          [
            ...headers,
            ["Content-Length", String(Buffer.byteLength(body))],
            ["Connection", "close"],
          ],
          body,
        ),
      );

      return;
    }

    const { forward } = decision;
    const upgrade = request.headers.upgrade ?? "websocket";

    const upstream = upstreamRequest(new URL(forward.url), request.method ?? "GET", [
      ...endToEnd(forward.headers),
      ["Connection", "Upgrade"],
      ["Upgrade", upgrade],
    ]);

    upstream.on("upgrade", (reply, upstreamSocket, upstreamHead) => {
      upstreamSocket.on("error", () => socket.destroy());
      socket.on("close", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => socket.destroy());
      socket.write(
        rawResponse(101, "Switching Protocols", [
          ...responseHeaders(reply.rawHeaders).filter(([name]) => name !== "Cache-Control"),
          ["Connection", "Upgrade"],
          ["Upgrade", reply.headers.upgrade ?? upgrade],
        ]),
      );

      if (upstreamHead.length > 0) socket.write(upstreamHead);

      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
      options.log(`proxy: ${forward.label} 101 ${Date.now() - started}ms`);
    });
    upstream.on("response", (reply) => {
      socket.write(
        rawResponse(reply.statusCode ?? 502, reply.statusMessage ?? "", [
          ...responseHeaders(reply.rawHeaders).filter(
            ([name]) => name.toLowerCase() !== "content-length",
          ),
          ["Connection", "close"],
        ]),
      );
      reply.pipe(socket);
      options.log(`proxy: ${forward.label} ${reply.statusCode} ${Date.now() - started}ms`);
    });
    upstream.on("error", () => {
      options.log(`proxy: ${forward.label} 502 ${Date.now() - started}ms`);
      socket.end(
        rawResponse(502, "Bad Gateway", [["Cache-Control", "no-store"]], "Brain unavailable"),
      );
    });
    upstream.end();
  };

  // Serve is the only client; long uploads must not be cut off by Node's 300 s request timeout.
  const server = http.createServer({ requestTimeout: 0 }, (request, response) => {
    void onRequest(request, response);
  });

  server.on("upgrade", (request, socket, head) => {
    void onUpgrade(request, socket, head);
  });
  server.on("close", () => agent.destroy());

  return server;
};
