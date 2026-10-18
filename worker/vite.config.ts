import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import { spritesMetadataAlias } from "./sprites-alias.ts";

export default defineConfig({
  // SvelteKit owns the client build; expose it as already-built public assets.
  publicDir: "../pwa/build",
  plugins: [spritesMetadataAlias(), cloudflare()],
  run: { tasks: { build: { command: "vp build", dependsOn: ["@remote-opencode/pwa#build"] } } },
});
