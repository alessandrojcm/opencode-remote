/** The relay node's hostname on the User's tailnet (`TS_HOSTNAME`), and its MagicDNS origin. */
export const RELAY_HOSTNAME = "opencode";

/** Where the apps reach the Brain, and where pairing links point: the tailnet node, over HTTPS. */
export const RELAY_ORIGIN = `https://${RELAY_HOSTNAME}.tail74bef5.ts.net`;

/** The relay's page that redirects the owner's browser into the OpenCode app with a fresh code. */
export const PAIR_URL = `${RELAY_ORIGIN}/pair`;

/** The public hostname the User types to pair a device; it redirects to {@link PAIR_URL}. */
export const PAIR_DOMAIN = "opencode.alessandrojcm.dev";
