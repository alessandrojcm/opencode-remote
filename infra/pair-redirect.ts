import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { PAIR_DOMAIN, PAIR_URL } from "./relay-origin.ts";

/**
 * The address the User types to pair a device: a Worker on {@link PAIR_DOMAIN} that redirects to
 * the relay's `/pair`, which hands the OpenCode app a fresh code (a deep link on phones, a link to
 * paste on desktops). The redirect is
 * public, but its target resolves only on the tailnet and admits only the owner, so off the tailnet
 * it leads nowhere. It is a Worker on a custom domain, not a zone redirect rule, so it owns
 * nothing else in the zone.
 */
export const pairRedirect = Effect.gen(function* () {
  yield* Cloudflare.Worker("PairRedirect", {
    name: "remote-opencode-pair",
    script: `export default {
  fetch: () =>
    new Response(null, {
      status: 302,
      headers: { Location: ${JSON.stringify(PAIR_URL)}, "Cache-Control": "no-store" },
    }),
};
`,
    domain: PAIR_DOMAIN,
    workersDev: false,
  });
});
