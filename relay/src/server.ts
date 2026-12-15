// effect-boundary: a streaming reverse proxy that splices upgraded sockets, on node:http
import * as http from "node:http";
// effect-boundary: the proxy's upstream connections to the Brain, on node:https
import * as https from "node:https";
import { pipeline, type Duplex } from "node:stream";
import { Effect, Layer, Option, Schema } from "effect";
import { decide, pairingAnswer, RelayConfig, type RelaySettings } from "./relay-policy.ts";
import type { HeaderList, ProxyDecision, ProxyResponse, TailnetIdentity } from "./types.ts";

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

  const send = (response: http.ServerResponse, { status, headers, body }: ProxyResponse) => {
    response.writeHead(status, headers.map(([n, v]) => [n, v]).flat());
    response.end(body);
  };

  /** Asks the Brain for a pairing code and hands it to the owner's device (`pairingAnswer`). */
  const pair = (
    target: Extract<ProxyDecision, { pair: unknown }>["pair"],
    response: http.ServerResponse,
    started: number,
  ) => {
    const upstream = upstreamRequest(new URL(target.url), "POST", [
      ...endToEnd(target.headers),
      ["Content-Length", "0"],
    ]);

    upstream.on("response", (reply) => {
      const chunks: Buffer[] = [];

      reply.on("data", (chunk: Buffer) => chunks.push(chunk));
      reply.on("error", () => upstream.destroy());
      reply.on("end", () => {
        const status = reply.statusCode ?? 502;

        Effect.runPromise(
          pairingAnswer(target.origin, target.handoff, status, Buffer.concat(chunks).toString()),
        ).then(
          (answer) => {
            options.log(
              `proxy: ${target.label} ${answer.respond.status} ${Date.now() - started}ms`,
            );
            send(response, answer.respond);
          },
          () => fail(response, 500, "Relay error"),
        );
      });
    });
    // Errors can carry the upstream URL, and with it the password.
    upstream.on("error", () => {
      options.log(`proxy: ${target.label} 502 ${Date.now() - started}ms`);
      fail(response, 502, "Brain unavailable");
    });
    upstream.end();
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

    if ("pair" in decision) return pair(decision.pair, response, started);

    if ("respond" in decision) return send(response, decision.respond);

    const { forward } = decision;

    const upstream = upstreamRequest(
      new URL(forward.url),
      request.method ?? "GET",
      endToEnd(forward.headers),
    );

    upstream.on("response", (reply) => {
      response.writeHead(reply.statusCode ?? 502, responseHeaders(reply.rawHeaders).flat());
      response.flushHeaders();
      // pipeline, not pipe: a Brain response that breaks off mid-stream (an SSE stream, say) must
      // end the client's response too, so the client sees it and reconnects.
      pipeline(reply, response, (error) =>
        options.log(
          `proxy: ${forward.label} ${error ? "interrupted" : reply.statusCode} ${Date.now() - started}ms`,
        ),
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

    if ("pair" in decision) {
      socket.end(
        rawResponse(400, "Bad Request", [["Cache-Control", "no-store"]], "Not upgradable"),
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

    // The client can hang up while the Brain is still answering (waking, say). Server sockets are
    // half-open, so that arrives as `end` before `close`: either one drops the upstream request,
    // and any socket it upgrades to later.
    // A paused socket reports neither, so keep reading it, holding any early bytes for the Brain.
    const cancel = () => upstream.destroy();
    const early: Buffer[] = [];
    const hold = (chunk: Buffer) => void early.push(chunk);

    socket.once("end", cancel);
    socket.once("close", cancel);
    socket.on("data", hold);

    upstream.on("upgrade", (reply, upstreamSocket, upstreamHead) => {
      socket.off("end", cancel);
      socket.off("close", cancel);
      socket.off("data", hold);
      socket.pause();

      if (socket.destroyed || socket.readableEnded) return upstreamSocket.destroy();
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

      for (const chunk of early) upstreamSocket.write(chunk);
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
      pipeline(reply, socket, () => {});
      options.log(`proxy: ${forward.label} ${reply.statusCode} ${Date.now() - started}ms`);
    });
    upstream.on("error", () => {
      if (socket.destroyed) return;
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
