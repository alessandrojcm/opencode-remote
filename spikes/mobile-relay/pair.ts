// Spike: `opencode pair` for the embedded dogfood Brain, printing a link on the relay hostname.
//
//   mise exec -- fnox --no-daemon exec -- node spikes/mobile-relay/pair.ts
//
// Reads SPRITE_TOKEN from the environment, the Brain password from the Brain Sprite, asks the
// Brain for a single-use pairing code (5 minutes) and prints the link to paste into the app.
// Nothing secret is printed except the one-time code inside the link.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const RELAY = process.env.RELAY_ORIGIN ?? "https://brain-app.alessandrojcm.dev";
const state = JSON.parse(readFileSync(".dogfood/state.json", "utf8")) as {
  organization: string;
  brain: string;
};

const token = process.env.SPRITE_TOKEN?.trim();

if (!token) throw new Error("SPRITE_TOKEN is empty; run through `fnox exec`.");

const sprite = (args: string[]) =>
  execFileSync("sprite", ["-o", state.organization, "-s", state.brain, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SPRITE_TOKEN: token },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const origin = /https:\/\/[^\s"'<>]+\.sprites\.app/.exec(sprite(["url"]))?.[0];

if (!origin) throw new Error(`Could not read the URL of ${state.brain}.`);

const password = sprite([
  "exec",
  "--no-stdin",
  "--",
  "cat",
  "/home/sprite/.config/remote-opencode-dogfood/brain-password",
]);

const target = new URL("/api/pair", origin);
target.searchParams.set("auth_token", btoa(`opencode:${password}`));

const response = await fetch(target, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
});

if (!response.ok) throw new Error(`Pairing request failed with HTTP ${response.status}.`);
const { code, expires_in } = (await response.json()) as { code: string; expires_in: number };

console.log(`Paste into the OpenCode app's server field (single use, ${expires_in / 60} minutes):`);
console.log(`\n  ${RELAY}/auth/connect/${code}\n`);
