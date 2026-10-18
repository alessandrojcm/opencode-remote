import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Miniflare, Response as MiniflareResponse, convertV4MiniflareOptions } from "miniflare";
import { expect, it } from "vite-plus/test";
import { buildSpritesFixture } from "./sprites-fixture.ts";

it("runs the emitted SDK bundle in workerd without package metadata reads", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "ticket30-bundle-"));
  let runtime: Miniflare | undefined;

  try {
    const code = await buildSpritesFixture(directory);
    const calls: { url: string; token: string | null; agent: string | null }[] = [];

    expect(code).not.toContain("require('../package.json')");
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: code,
        compatibilityDate: "2026-10-18",
        compatibilityFlags: ["nodejs_compat"],
        outboundService: (request) => {
          calls.push({
            url: request.url,
            token: request.headers.get("Authorization"),
            agent: request.headers.get("User-Agent"),
          });

          return MiniflareResponse.json({
            id: "sprite-1",
            name: "sbx-bundle",
            status: "cold",
            labels: [],
          });
        },
      }),
    );
    const response = await runtime.dispatchFetch("http://localhost/get");

    expect(calls).toEqual([
      {
        url: "https://api.sprites.dev/v1/sprites/sbx-bundle",
        token: "Bearer bundle-fixture",
        agent: "sprites-js/0.2.3",
      },
    ]);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toEqual({
      id: "sprite-1",
      name: "sbx-bundle",
      status: "cold",
      labels: [],
    });
  } finally {
    await runtime?.dispose();
    await rm(directory, { recursive: true });
  }
}, 30000);
