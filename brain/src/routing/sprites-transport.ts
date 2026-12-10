import path from "node:path";
import { Schema } from "effect";
import {
  SandboxTransports,
  sshTarget,
  USER_PATH,
  type SshOptions,
  type SshTarget,
} from "./transport.ts";

/**
 * How the Brain reaches Sprite Sandboxes, chosen by `BRAIN_SANDBOX_TRANSPORT`:
 *
 * - `sprite-proxy` (Sprites 1, the default until the dogfood moves): ssh to a host alias that the
 *   Brain's ssh config resolves, through a `sprite proxy` ProxyCommand holding a Sprites token.
 * - `sprites-internal` (Sprites 2): plain ssh to the Sandbox's sshd TCP service at
 *   `sshd--<sandbox>.sprite.internal:2222`, allowed by an org service grant. No proxy, no token.
 */
export const SandboxTransportKind = Schema.Literals(["sprite-proxy", "sprites-internal"]);

export type SandboxTransportKind = typeof SandboxTransportKind.Type;

/** Sprites 1 images keep their runtime shims, `node` and `npm` included, in `/.sprite/bin`. */
export const SPRITE_PROXY_PATH: readonly string[] = [...USER_PATH, "/.sprite/bin"];

/**
 * The Sprites 2 image's `/.sprite/bin` holds only the Sprite CLIs; `node` and `npm` are mise
 * shims, which a non-interactive ssh shell's PATH lacks (verified 2026-12-08).
 */
export const SPRITES_INTERNAL_PATH: readonly string[] = [
  ...USER_PATH,
  "/.sprite/bin",
  "/usr/local/share/mise/shims",
];

/** The port every Sandbox's sshd listens on, on either network. */
export const SANDBOX_SSH_PORT = 2222;

/**
 * How long an idle ControlMaster stays after its last session. Over the internal network an
 * open connection holds both the Sandbox and the Brain awake, so this is also how long both stay
 * up after the Brain's last session to the Sandbox (each sleeps about 30 s after that).
 */
export const CONTROL_PERSIST_SECONDS = 60;

/**
 * Brain-owned ssh state for Sandboxes Project creation made: the Brain's key pair and one pinned
 * host key per Sandbox name.
 */
export const sandboxSshKey = (directory: string) => path.join(directory, "id_ed25519");

export const sandboxKnownHosts = (directory: string, sandbox: string) =>
  path.join(directory, "known_hosts", sandbox);

/** The ssh config `sprite-proxy` Sandboxes made by Project creation are reached with. */
export const sandboxSshConfig = (directory: string) => path.join(directory, "config");

/** A Sandbox's sshd as a granted Sprite reaches it over the internal network. */
export const internalHost = (sandbox: string) => `sshd--${sandbox}.sprite.internal`;

export interface SpritesInternalOptions {
  /** Brain-owned ssh state (`sandboxSshKey`, `sandboxKnownHosts`). */
  readonly directory: string;
  /** The ssh client; `ssh` on PATH. */
  readonly command?: string | undefined;
}

/**
 * The complete ssh invocation for one Sandbox over the internal network. `-F none` keeps the
 * Brain's own ssh config out. The host key is pinned per Sandbox name (`HostKeyAlias`), so a
 * Reset that replaces a Sandbox under a new name gets its own pin from `connect` and never meets
 * the old one; a Sandbox recreated under the same name has its pin overwritten by `connect`.
 */
export function spritesInternalTarget(options: SpritesInternalOptions, sandbox: string): SshTarget {
  const option = (setting: string) => ["-o", setting];

  return {
    command: options.command ?? "ssh",
    host: internalHost(sandbox),
    options: [
      "-F",
      "none",
      ...option(`Port=${SANDBOX_SSH_PORT}`),
      ...option("User=sprite"),
      ...option(`IdentityFile=${sandboxSshKey(options.directory)}`),
      ...option("IdentitiesOnly=yes"),
      ...option("BatchMode=yes"),
      ...option(`HostKeyAlias=${sandbox}`),
      ...option(`UserKnownHostsFile=${sandboxKnownHosts(options.directory, sandbox)}`),
      ...option("GlobalKnownHostsFile=/dev/null"),
      ...option("StrictHostKeyChecking=yes"),
      // A cold Sandbox wakes in 2-4 s; leave room for a slow one.
      ...option("ConnectTimeout=30"),
      ...option("ServerAliveInterval=15"),
      ...option("ServerAliveCountMax=4"),
      ...option("ControlMaster=auto"),
      ...option(`ControlPersist=${CONTROL_PERSIST_SECONDS}`),
      // Short: socket paths of 104 bytes or more are rejected on macOS. `brain-service` finds
      // leftover masters by this prefix.
      ...option("ControlPath=/tmp/ro-%C"),
    ],
    path: SPRITES_INTERNAL_PATH,
  };
}

export interface SpriteTransportOptions {
  readonly kind: SandboxTransportKind;
  /** Brain-owned ssh state for Sandboxes Project creation made. */
  readonly directory: string;
  /** Routes-file ssh settings; a listed Sandbox uses them on either network. */
  readonly listed: (sandbox: string) => SshOptions | undefined;
  /** Whether Project creation makes `sbx-*` Sandboxes (`sprite-proxy` then uses its config). */
  readonly provisioned: boolean;
  /** The ssh client for `sprites-internal`; `ssh` on PATH. */
  readonly command?: string | undefined;
}

/** The `SandboxTransports` Layer for `kind`, for the composition root. */
export function spriteTransports(options: SpriteTransportOptions) {
  if (options.kind === "sprites-internal")
    return SandboxTransports.layerSsh((sandbox) => {
      const listed = options.listed(sandbox);

      return listed
        ? sshTarget(sandbox, listed, SPRITES_INTERNAL_PATH)
        : spritesInternalTarget(options, sandbox);
    });

  return SandboxTransports.layer(
    (sandbox) =>
      options.listed(sandbox) ??
      (options.provisioned && sandbox.startsWith("sbx-")
        ? { options: ["-F", sandboxSshConfig(options.directory)] }
        : undefined),
    SPRITE_PROXY_PATH,
  );
}
