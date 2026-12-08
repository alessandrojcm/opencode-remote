import type { IncomingMessage } from "node:http";
import type { Plugin, ProxyOptions } from "vite";
import { signLocalJwt } from "./local-auth.ts";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const loopbackPeers = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const protectedPath = /^\/(api|auth|oauth|cdn-cgi)(\/|$)/i;

export function localDevRequestAllowed(request: IncomingMessage, websocket = false): boolean {
  if (!loopbackPeers.has(request.socket.remoteAddress ?? "")) return false;
  const url = URL.parse(`http://${request.headers.host ?? ""}`);

  if (
    !url ||
    !loopbackHosts.has(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    return false;
  const origin = request.headers.origin;

  if ((origin && origin !== url.origin) || (websocket && !origin)) return false;

  return request.headers["sec-fetch-site"] !== "cross-site";
}

/** Local identity stays in Vite's Node process; the real Worker still verifies its signature. */
export async function devGatewayProxy(gateway: string | undefined): Promise<Plugin> {
  if (!gateway) return { name: "frontend-only-development", apply: "serve" };
  const target = URL.parse(gateway);

  if (
    !target ||
    target.protocol !== "http:" ||
    !loopbackHosts.has(target.hostname) ||
    target.username ||
    target.password ||
    target.pathname !== "/" ||
    target.search ||
    target.hash
  )
    throw new Error("PWA_DEV_GATEWAY_URL must name a loopback HTTP gateway origin.");

  let token = "";
  let expires = 0;

  const refresh = async () => {
    if (Date.now() < expires) return token;
    token = await signLocalJwt();
    expires = Date.now() + 4 * 60_000;

    return token;
  };

  await refresh();

  const proxy: ProxyOptions = {
    target: target.origin,
    ws: true,
    changeOrigin: false,
    configure(instance) {
      instance.on("proxyReqWs", (outgoing, request, socket) => {
        if (!localDevRequestAllowed(request, true)) {
          outgoing.destroy();
          socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");

          return;
        }

        outgoing.setHeader("cf-access-jwt-assertion", token);
      });
    },
  };

  return {
    name: "local-gateway-proxy",
    apply: "serve",
    config: () => ({ server: { proxy: { "^/(api|auth|oauth|cdn-cgi)(/|$)": proxy } } }),
    configureServer(server) {
      const timer = setInterval(() => {
        void refresh().catch(() => {
          server.config.logger.error("Could not renew the local development identity.");
        });
      }, 60_000);

      timer.unref();
      server.httpServer?.once("close", () => {
        clearInterval(timer);
      });

      server.middlewares.use((request, response, next) => {
        if (!protectedPath.test(request.url ?? "")) return next();

        if (!localDevRequestAllowed(request)) {
          response.writeHead(403, { "content-type": "text/plain", "cache-control": "no-store" });
          response.end("Local development API requires a same-origin loopback request.");

          return;
        }

        void refresh()
          .then((value) => {
            request.headers["cf-access-jwt-assertion"] = value;
            next();
          })
          .catch(() => {
            response.writeHead(503, { "content-type": "text/plain", "cache-control": "no-store" });
            response.end("Local development identity unavailable.");
          });
      });
    },
  };
}
