import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { boundedWarmPool } from "../tooling/test/pool-warm.ts";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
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
  },
});
