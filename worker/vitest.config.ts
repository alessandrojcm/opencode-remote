import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { boundedWarmPool } from "../tooling/test/pool-warm.ts";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The relay node starts offline: no login to Tailscale from tests.
      // Every outbound fetch, Tailscale's control requests included, fails at once.
      miniflare: {
        bindings: { TS_CONTROL_URL: "http://control.invalid" },
        outboundService: () => new Response("offline", { status: 503 }),
      },
    }),
    {
      name: "bounded-worker-warm-modules",
      configureVitest({ project }) {
        if (project.config.poolRunner)
          project.config.poolRunner = boundedWarmPool(project.config.poolRunner);
      },
    },
  ],
  test: {
    name: "worker",
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.property.test.ts"],
  },
});
