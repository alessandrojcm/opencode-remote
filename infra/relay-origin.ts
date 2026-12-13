/** The relay node's hostname on the User's tailnet (`TS_HOSTNAME`), and its MagicDNS origin. */
export const RELAY_HOSTNAME = "opencode";

/** Where the apps reach the Brain, and where pairing links point: the tailnet node, over HTTPS. */
export const RELAY_ORIGIN = `https://${RELAY_HOSTNAME}.tail74bef5.ts.net`;
