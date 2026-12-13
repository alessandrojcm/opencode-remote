// Secrets are not present in the Wrangler configuration; the stack (infra/stack.ts) binds them.
interface Env {
  /** Tailscale auth key; used only when the node has no stored identity. */
  TS_AUTHKEY?: string;
  /** Tests only: a control server that never answers, so the node starts offline. */
  TS_CONTROL_URL?: string;
  /** The Tailscale login whose devices the relay admits. */
  TAILNET_OWNER?: string;
  BRAIN_ORIGIN?: string;
  /** Sprites 2 child token with only `proxy` on the Brain Sprite: the relay's bearer. */
  BRAIN_RELAY_TOKEN?: string;
  BRAIN_PASSWORD?: string;
}
