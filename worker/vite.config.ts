import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import { spritesMetadataAlias } from "./sprites-alias.ts";

export default defineConfig({
  plugins: [spritesMetadataAlias(), cloudflare()],
  run: { tasks: { build: { command: "vp build" } } },
});
