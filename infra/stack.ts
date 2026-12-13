import { privateSpriteOrigin } from "@remote-opencode/contracts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { RELAY_HOSTNAME, RELAY_ORIGIN } from "./relay-origin.ts";

/** The relay node's cron trigger: it starts the node after a deploy or an eviction. */
export const RELAY_SCHEDULE = "* * * * *";

export interface InfrastructureConfig {
  /** The Tailscale login whose devices the relay admits (ADR 0006). */
  readonly tailnetOwner: string;
  /**
   * A reusable, pre-approved Tailscale auth key. The node keeps its identity in Durable Object
   * storage, so the key is used only when that state is missing.
   */
  readonly tailscaleAuthKey: Redacted.Redacted<string>;
  /** The Brain Sprite's private URL (`infra/brain.ts`), validated there. */
  readonly brainOrigin: Input<string>;
  /** The relay's bearer: a child token with only `proxy` on the Brain Sprite. */
  readonly brainRelayToken: Input<Redacted.Redacted<string>>;
  readonly brainPassword: Input<Redacted.Redacted<string>>;
}

/**
 * The relay Worker (`worker/`): a Durable Object that is a node on the User's tailnet and
 * forwards to the Brain's private Sprite URL. It has no public route; its custom domain from the
 * Cloudflare One design is detached.
 */
export const infrastructure = (config: InfrastructureConfig) =>
  Effect.gen(function* () {
    const brainOrigin = isResolved(config.brainOrigin)
      ? normalizeBrainOrigin(config.brainOrigin)
      : config.brainOrigin;

    yield* Cloudflare.Worker("Gateway", {
      main: "./worker/dist/remote_opencode/index.js",
      bundle: false,
      compatibility: { date: "2026-10-18", flags: ["nodejs_compat"] },
      domain: null,
      workersDev: false,
      crons: [RELAY_SCHEDULE],
      // The Tailscale engine runs WireGuard, TLS and the proxy in the object's isolate.
      limits: { cpuMs: 300_000 },
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      },
      env: {
        NODE: Cloudflare.DurableObject("RelayNode"),
        TS_HOSTNAME: RELAY_HOSTNAME,
        TS_AUTHKEY: config.tailscaleAuthKey,
        TAILNET_OWNER: config.tailnetOwner,
        BRAIN_ORIGIN: brainOrigin,
        BRAIN_RELAY_TOKEN: config.brainRelayToken,
        BRAIN_PASSWORD: config.brainPassword,
      },
    });

    return { relayOrigin: RELAY_ORIGIN };
  });

function normalizeBrainOrigin(origin: string): string {
  const parsed = privateSpriteOrigin(origin);

  if (!parsed)
    throw new Error("BRAIN_ORIGIN must be an https://<name>.sprites.app origin without a path");

  return parsed.origin;
}
