import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  // SvelteKit owns the client build; expose it as already-built public assets.
  publicDir: "../pwa/build",
  plugins: [cloudflare()],
  run: { tasks: { build: { command: "vp build", dependsOn: ["@remote-opencode/pwa#build"] } } },
});
