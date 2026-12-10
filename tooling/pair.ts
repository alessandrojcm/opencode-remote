// Pairs an OpenCode client with the production Brain: `opencode pair` for the embedded Brain,
// printing a link on the relay hostname instead of the Brain's own URL.
//
//   mise exec -- fnox --no-daemon exec -- pnpm run pair
//
// Set DOGFOOD_TRANSPORT=sprites-internal and DOGFOOD_ORG for the Sprites 2 Brain, whose state is in
// `.dogfood/sprites-2/` and whose URL opens with the root `SPRITES2_TOKEN` instead.
// Reads SPRITE_TOKEN from the environment and the Brain password from the Brain Sprite (the
// dogfood Brain's private file), asks the Brain for a single-use pairing code (5 minutes) and
// prints the link to paste into the OpenCode app's server field, plus a QR code for the app's
// scanner. Nothing secret is printed except the one-time code inside the link and the QR code.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { renderUnicodeCompact } from "uqr";
import { RELAY_ORIGIN } from "../infra/relay-origin.ts";
import {
  configDirectory,
  loadState,
  localDirectory,
  remote,
  run,
  settings,
  type Settings,
} from "./dogfood/bootstrap.ts";

const PairingCode = Schema.Struct({ code: Schema.String, expires_in: Schema.Number });

/** The link the app redeems through the relay; OpenCode serves `/auth/connect/:code` itself. */
export const pairingLink = (relayOrigin: string, code: string) =>
  new URL(`/auth/connect/${encodeURIComponent(code)}`, relayOrigin).href;

/**
 * The token the `sprite` CLI children and the pairing request present: for Sprites 2 the root
 * token (CI's `SPRITES2_ROOT_TOKEN`, else fnox's `SPRITES2_TOKEN`, as `dogfood.ts` selects it),
 * never fnox's Sprites 1 `SPRITE_TOKEN`; otherwise `SPRITE_TOKEN`. Blank is `undefined`.
 */
export function pairingToken(
  transport: Settings["transport"],
  environment: NodeJS.ProcessEnv,
): string | undefined {
  const token =
    transport === "sprites-internal"
      ? environment.SPRITES2_ROOT_TOKEN || environment.SPRITES2_TOKEN
      : environment.SPRITE_TOKEN;

  return token?.trim() || undefined;
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const selected = settings(process.env);
  const state = loadState(path.join(localDirectory(root, selected), "state.json"), selected, false);
  const token = pairingToken(selected.transport, process.env);

  if (!token) throw new Error("The Sprites token is empty; run through `fnox exec`.");

  // The `sprite` CLI children read SPRITE_TOKEN. Assigning only a real value: `process.env`
  // stringifies, so assigning `undefined` would store "undefined".
  process.env.SPRITE_TOKEN = token;

  const origin = /https:\/\/[^\s"'<>]+\.sprites\.app/.exec(
    run("sprite", ["-o", state.organization, "-s", state.brain, "url"]),
  )?.[0];

  if (!origin) throw new Error(`Could not read the URL of ${state.brain}.`);
  const password = remote(run, selected, state.brain, `cat ${configDirectory}/brain-password`);
  const target = new URL("/api/pair", origin);
  target.searchParams.set("auth_token", btoa(`opencode:${password}`));

  const response = await fetch(target, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "manual",
  });

  if (!response.ok) throw new Error(`Pairing request failed with HTTP ${response.status}.`);
  const { code, expires_in } = Schema.decodeUnknownSync(PairingCode)(await response.json());

  const relay = process.env.RELAY_ORIGIN ?? RELAY_ORIGIN;

  console.log(
    `\n  Open the link or scan the code in the OpenCode app (single use, ${Math.round(expires_in / 60)} minutes).\n`,
  );
  console.log(`  ${pairingLink(relay, code)}\n`);
  // The payload `opencode pair` encodes, so the app's scanner reads it the same way.
  console.log(
    renderUnicodeCompact(JSON.stringify({ code, urls: [relay] }), { border: 2 })
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n"),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
