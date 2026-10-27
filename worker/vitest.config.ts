import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { testAudience, testIssuer, testJwks } from "../tooling/test/jwt";
import { boundedWarmPool } from "../tooling/test/pool-warm.ts";
import { spritesMetadataAlias } from "./sprites-alias.ts";

export default defineConfig({
  plugins: [
    spritesMetadataAlias(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          GATEWAY_MODE: "local",
          LOCAL_JWT_JWKS: JSON.stringify(testJwks),
          LOCAL_JWT_ISSUER: testIssuer,
          LOCAL_JWT_AUDIENCE: testAudience,
        },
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
  test: { name: "worker", include: ["test/**/*.test.ts"] },
});
