import { TailnetObject, type Tailnet, type TailnetOptions } from "@remote-opencode/tailnet";
import { Effect, Layer } from "effect";
import { decide, RelayConfig, relaySettings } from "./relay-policy.ts";

/** One relay node per deployment; the cron trigger and every caller use this name. */
const NODE_NAME = "main";

/**
 * The node's tag, defined in the tailnet policy's `tagOwners`. A tagged node is no user's device,
 * so `decide` never admits it, and its node key does not expire.
 */
const RELAY_TAG = "tag:opencode-relay";

/** The engine's own lines worth keeping: the proxy's per-request line and certificate events. */
const kept = /^(proxy|https):/;

/**
 * The relay: a Tailscale node on the User's tailnet that serves OpenCode's API on
 * `https://<TS_HOSTNAME>.<tailnet>.ts.net` and forwards to the Brain's private Sprite URL
 * (ADR 0006). `@remote-opencode/tailnet` keeps the node in memory with an alarm and its Tailscale
 * state in this object's storage; `decide` admits or refuses each request.
 */
// effect-boundary: a Durable Object class whose tailnet-do base calls Promise-returning hooks
export class RelayNode extends TailnetObject<Env> {
  override tailnetOptions(): TailnetOptions {
    return {
      authKey: this.env.TS_AUTHKEY,
      hostname: this.env.TS_HOSTNAME,
      controlURL: this.env.TS_CONTROL_URL,
      tags: [RELAY_TAG],
      onLog: (line) => {
        if (kept.test(line)) console.log(line);
      },
    };
  }

  override async onTailnet(tailnet: Tailnet) {
    const config = Layer.succeed(RelayConfig, relaySettings(this.env));

    const https = tailnet.proxyHTTPS(443, (head, who) =>
      Effect.runPromise(decide(head, who).pipe(Effect.provide(config))),
    );

    https.ready.then(
      (cert) => console.log(`https: serving ${cert.domain}, certificate expires ${cert.expiry}`),
      (error: Error) => console.log(`https: not ready: ${error.message}`),
    );
  }
}

/**
 * The Worker has no route: the cron trigger starts the relay node after a deploy or an eviction,
 * and logs its state. Requests reach the node over the tailnet, never through `fetch`.
 */
// effect-boundary: the Workers fetch and scheduled exports
export default {
  fetch: () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } }),
  scheduled: async (_controller, env) => {
    const status = await env.NODE.getByName(NODE_NAME).tailnetStatus();

    console.log(
      JSON.stringify({
        relay: status.state,
        certExpiry: status.certExpiry ?? null,
        certError: status.certError ?? null,
      }),
    );
  },
} satisfies ExportedHandler<Env>;
