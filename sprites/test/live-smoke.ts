import { Effect, Redacted } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { buildSpritesFixture } from "../../tooling/test/sprites-fixture.ts";
import { Sprites } from "../src/index.ts";

const token = process.env.SPRITE_TOKEN;

if (!token) throw new Error("SPRITE_TOKEN is required; activate it through fnox");

const name = `sbx-ticket30-${crypto.randomUUID().slice(0, 8)}`;

const sprites = await Effect.runPromise(
  Sprites.pipe(Effect.provide(Sprites.layer({ prefix: "sbx-", token: Redacted.make(token) }))),
);

console.log(`LIVE_SMOKE_RESOURCE=${name}`);

let created = false;
const directory = await mkdtemp(resolve(tmpdir(), "ticket30-live-bundle-"));
let runtime: Miniflare | undefined;

const destroyCreated = async () => {
  if (!created) return;

  await Effect.runPromise(sprites.destroy(name));
  console.log(`LIVE_SMOKE_CLEANUP=${name}:destroyed`);
};

try {
  await Effect.runPromise(sprites.create(name, ["ticket30-smoke"]));
  created = true;
  const info = await Effect.runPromise(sprites.get(name));
  const result = await Effect.runPromise(sprites.exec(name, ["printf", "ticket30-ok"]));

  if (info.name !== name || result.stdout !== "ticket30-ok" || result.exitCode !== 0)
    throw new Error("Live transport result mismatch");

  console.log("LIVE_SMOKE_NODE=passed");
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await buildSpritesFixture(directory),
      compatibilityDate: "2026-10-18",
      compatibilityFlags: ["nodejs_compat"],
    }),
  );

  const response = await runtime.dispatchFetch(`http://localhost/exec?name=${name}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const body = await response.text();

  if (response.status !== 200 || body !== JSON.stringify({ name, stdout: "ticket30-worker-ok" }))
    throw new Error("Worker transport result mismatch");

  console.log("LIVE_SMOKE_WORKER=passed");
} catch {
  console.error("LIVE_SMOKE=failed (credential and upstream details suppressed)");
  process.exitCode = 1;
} finally {
  try {
    await runtime?.dispose();
  } finally {
    try {
      await destroyCreated();
    } finally {
      await rm(directory, { recursive: true });
    }
  }
}
