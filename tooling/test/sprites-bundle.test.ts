import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Miniflare, Response as MiniflareResponse, convertV4MiniflareOptions } from "miniflare";
import { SPRITES_API_VERSION } from "@remote-opencode/sprites";
import { expect, it } from "vite-plus/test";
import { spriteResponse } from "../../sprites/test/fake-sprites-api.ts";
import { buildSpritesFixture } from "./sprites-fixture.ts";

it("runs the emitted Sprites client bundle in workerd", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "ticket30-bundle-"));
  let runtime: Miniflare | undefined;

  try {
    const code = await buildSpritesFixture(directory);
    const calls: { url: string; token: string | null; version: string | null }[] = [];

    expect(code).not.toContain("require(");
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
            version: request.headers.get("Sprites-Api-Version"),
          });

          return MiniflareResponse.json(
            spriteResponse({ id: "sprite-1", name: "sbx-bundle", status: "cold", labels: [] }),
          );
        },
      }),
    );
    const response = await runtime.dispatchFetch("http://localhost/get");

    expect(calls).toEqual([
      {
        url: "https://api.sprites.dev/v1/sprites/sbx-bundle",
        token: "Bearer bundle-fixture",
        version: SPRITES_API_VERSION,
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
