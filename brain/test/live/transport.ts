import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Schema } from "effect";
import {
  SandboxTransportKind,
  SPRITE_PROXY_PATH,
  spriteTransports,
  spritesInternalTarget,
} from "../../src/routing/sprites-transport.ts";
import { pathLine, sshTarget, type SshTarget } from "../../src/routing/transport.ts";

/**
 * The Sandbox and transport the live suites use:
 *
 * - `BRAIN_LIVE_SANDBOX`: the Sandbox's name (its ssh host alias for `sprite-proxy`).
 * - `BRAIN_LIVE_TRANSPORT`: `sprite-proxy` (the default: plain `ssh <name>` through the host's
 *   ssh config) or `sprites-internal` (the Sprites 2 internal network; needs
 *   `BRAIN_LIVE_SSH_DIRECTORY`, the Brain-owned key and pinned host keys `connect` writes).
 */
const sandbox = process.env.BRAIN_LIVE_SANDBOX;

if (!sandbox) throw new Error("BRAIN_LIVE_SANDBOX (a Sandbox name) is required");

export const liveSandbox: string = sandbox;

export const liveTransportKind = Schema.decodeUnknownSync(SandboxTransportKind)(
  process.env.BRAIN_LIVE_TRANSPORT ?? "sprite-proxy",
);

const directory = process.env.BRAIN_LIVE_SSH_DIRECTORY ?? "";

if (liveTransportKind === "sprites-internal" && !directory)
  throw new Error("BRAIN_LIVE_SSH_DIRECTORY is required for the sprites-internal transport");

/** The transport Layer under test, as the composition root selects it. */
export const liveTransports = spriteTransports({
  kind: liveTransportKind,
  directory,
  listed: () => undefined,
  provisioned: false,
});

/** The same ssh invocation the transport uses, for checks that must not go through it. */
export const liveTarget: SshTarget =
  liveTransportKind === "sprites-internal"
    ? spritesInternalTarget({ directory }, liveSandbox)
    : sshTarget(liveSandbox, undefined, SPRITE_PROXY_PATH);

/** The PATH statement the transport puts before every line. */
export const liveToolPath = pathLine(liveTarget.path);

const run = promisify(execFile);

/** Runs `line` on the Sandbox over plain ssh, rather than through the code under test. */
export const liveSsh = async (line: string) =>
  (
    await run(liveTarget.command, ["-T", ...liveTarget.options, liveTarget.host, line], {
      encoding: "utf8",
    })
  ).stdout;
