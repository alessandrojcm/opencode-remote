import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { spriteTransports, spritesInternalTarget } from "../../src/routing/sprites-transport.ts";
import { pathLine, type SshTarget } from "../../src/routing/transport.ts";

/**
 * The Sandbox and transport the live suites use, over the internal network as the composition
 * root reaches it:
 *
 * - `BRAIN_LIVE_SANDBOX`: the Sandbox's name.
 * - `BRAIN_LIVE_SSH_DIRECTORY`: the Brain-owned key and pinned host keys `connect` writes.
 */
const sandbox = process.env.BRAIN_LIVE_SANDBOX;

if (!sandbox) throw new Error("BRAIN_LIVE_SANDBOX (a Sandbox name) is required");

export const liveSandbox: string = sandbox;

const directory = process.env.BRAIN_LIVE_SSH_DIRECTORY ?? "";

if (!directory) throw new Error("BRAIN_LIVE_SSH_DIRECTORY is required");

/** The transport Layer under test, as the composition root builds it. */
export const liveTransports = spriteTransports({ directory, listed: () => undefined });

/** The same ssh invocation the transport uses, for checks that must not go through it. */
export const liveTarget: SshTarget = spritesInternalTarget({ directory }, liveSandbox);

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
