import { privateSpriteOrigin } from "@remote-opencode/contracts";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { pairRedirect } from "./pair-redirect.ts";
import { PAIR_DOMAIN, RELAY_ORIGIN } from "./relay-origin.ts";
import { relay } from "./relay.ts";

export interface InfrastructureConfig {
  /** The relay image (`relay/Dockerfile`), pushed by the Deploy workflow. */
  readonly relayImage: string;
  /** The Tailscale login whose devices the relay admits (ADR 0007). */
  readonly tailnetOwner: string;
  /** A Tailscale OAuth client secret that can create auth keys for the relay's tag. */
  readonly tailscaleClientSecret: Redacted.Redacted<string>;
  /** The Brain Sprite's private URL (`infra/brain.ts`), validated here. */
  readonly brainOrigin: Input<string>;
  /** The relay's bearer: a child token with only `proxy` on the Brain Sprite. */
  readonly brainRelayToken: Input<Redacted.Redacted<string>>;
  readonly brainPassword: Input<Redacted.Redacted<string>>;
}

/**
 * The relay ([`relay.ts`](relay.ts)): a Fly Machine that is a node on the User's tailnet and
 * forwards to the Brain's private Sprite URL. It has no public route.
 */
export const infrastructure = (config: InfrastructureConfig) =>
  Effect.gen(function* () {
    const brainOrigin = isResolved(config.brainOrigin)
      ? normalizeBrainOrigin(config.brainOrigin)
      : config.brainOrigin;

    yield* relay({
      image: config.relayImage,
      tailnetOwner: config.tailnetOwner,
      tailscaleClientSecret: config.tailscaleClientSecret,
      brainOrigin,
      brainRelayToken: config.brainRelayToken,
      brainPassword: config.brainPassword,
    });

    yield* pairRedirect;

    return { relayOrigin: RELAY_ORIGIN, pairUrl: `https://${PAIR_DOMAIN}` };
  });

function normalizeBrainOrigin(origin: string): string {
  const parsed = privateSpriteOrigin(origin);

  if (!parsed)
    throw new Error("BRAIN_ORIGIN must be an https://<name>.sprites.app origin without a path");

  return parsed.origin;
}
