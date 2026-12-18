import * as Fly from "@alchemy.run/fly";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { RELAY_HOSTNAME } from "./relay-origin.ts";

/**
 * The Fly organization the Brain's Sprites belong to; the relay Machine runs beside them. It is the
 * slug its apps report (`alessandro-cuppari`), not the `personal` alias: Alchemy replaces the App
 * whenever the declared slug differs from the reported one.
 */
export const RELAY_ORGANIZATION = "alessandro-cuppari";

/** Nearest Fly region to the User (London). */
export const RELAY_REGION = "lhr";

/** The tag the node joins with; the tailnet policy defines it and keeps it from starting connections. */
export const RELAY_TAG = "tag:opencode-relay";

export interface RelayConfig {
  /** The relay image (`relay/Dockerfile`), pushed by the Deploy workflow. */
  readonly image: string;
  /** The Tailscale login whose devices the relay admits (ADR 0007). */
  readonly tailnetOwner: string;
  /**
   * A Tailscale OAuth client secret allowed to create auth keys for {@link RELAY_TAG}. The
   * Machine uses it only when its volume holds no Tailscale state; it does not expire.
   */
  readonly tailscaleClientSecret: Redacted.Redacted<string>;
  /** The Brain Sprite's private URL, validated by the stack. */
  readonly brainOrigin: Input<string>;
  /** The relay's bearer: a child token with only `proxy` on the Brain Sprite. */
  readonly brainRelayToken: Input<Redacted.Redacted<string>>;
  readonly brainPassword: Input<Redacted.Redacted<string>>;
}

/**
 * The relay (ADR 0007): one always-on Fly Machine running Tailscale and the relay server behind
 * `tailscale serve`. It has no public services or addresses; it is reachable only over the tailnet.
 * Tailscale's node key and certificate live on its volume, so restarts keep the node's name and
 * certificate.
 */
export const relay = (config: RelayConfig) =>
  Effect.gen(function* () {
    const app = yield* Fly.App("Relay", {
      name: "remote-opencode-relay",
      orgSlug: RELAY_ORGANIZATION,
    });

    const authKey = yield* Fly.Secret("RelayTailscaleAuthKey", {
      app,
      name: "TS_AUTHKEY",
      value: config.tailscaleClientSecret,
    });

    const relayToken = yield* Fly.Secret("RelayBrainToken", {
      app,
      name: "BRAIN_RELAY_TOKEN",
      value: config.brainRelayToken,
    });

    const password = yield* Fly.Secret("RelayBrainPassword", {
      app,
      name: "BRAIN_PASSWORD",
      value: config.brainPassword,
    });

    return yield* Fly.Machine("RelayMachine", {
      app,
      region: RELAY_REGION,
      image: config.image,
      guest: { cpuKind: "shared", cpus: 1, memoryMb: 256 },
      env: {
        TS_HOSTNAME: RELAY_HOSTNAME,
        TS_TAG: RELAY_TAG,
        TAILNET_OWNER: config.tailnetOwner,
        BRAIN_ORIGIN: config.brainOrigin,
        // Secrets reach a Machine only when it is updated: their digests make a rotation one.
        RELAY_SECRETS: Output.interpolate`${authKey.digest},${relayToken.digest},${password.digest}`,
      },
      mounts: [{ path: "/var/lib/tailscale", sizeGb: 1 }],
      services: [],
      restart: { policy: "always" },
    });
  });
