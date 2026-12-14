import { Option } from "effect";
import { relaySettings } from "./relay-policy.ts";
import { createRelayServer } from "./server.ts";

/** Where `tailscale serve` forwards (`start.sh`): fixed on both sides, so they cannot disagree. */
const RELAY_PORT = 8080;

// effect-boundary: the process entrypoint reads its environment and starts the node:http server
function main() {
  const settings = relaySettings(process.env);

  if (Option.isNone(settings))
    console.log(
      "relay: BRAIN_ORIGIN, BRAIN_RELAY_TOKEN, BRAIN_PASSWORD or TAILNET_OWNER is missing; every request is a 503",
    );

  // Localhost only: the identity header is trustworthy only because nothing but Serve reaches it.
  createRelayServer({ settings, log: (line) => console.log(line) }).listen(
    RELAY_PORT,
    "127.0.0.1",
    () => console.log(`relay: listening on 127.0.0.1:${RELAY_PORT}`),
  );
}

main();
