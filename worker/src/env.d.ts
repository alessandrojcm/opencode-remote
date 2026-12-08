// Secrets and optional bindings are not present in local Wrangler configuration.
interface Env {
  GATEWAY_MODE?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUDIENCE?: string;
  BRAIN_ORIGIN?: string;
  BRAIN_SPRITE_NAME?: string;
  /** Sprites 2 child token with only `proxy` on the Brain Sprite: the relay's bearer. */
  BRAIN_RELAY_TOKEN?: string;
  /** Exec-capable Brain token, only for out-of-band Config recovery (with BRAIN_SPRITE_NAME). */
  BRAIN_SPRITE_TOKEN?: string;
  BRAIN_PASSWORD?: string;
  LOCAL_JWT_JWKS?: string;
  LOCAL_JWT_ISSUER?: string;
  LOCAL_JWT_AUDIENCE?: string;
}
