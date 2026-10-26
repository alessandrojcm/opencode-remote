import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite-plus";
import { fileURLToPath } from "node:url";
import { playwright } from "vite-plus/test/browser-playwright";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  optimizeDeps: {
    include: [
      "@opencode/client/effect",
      "effect/http",
      "effect/testing",
      "dompurify",
      "marked",
      "shiki/core",
      "shiki/engine/javascript",
      "shiki/themes/github-light.mjs",
      "shiki/langs/javascript.mjs",
      "shiki/langs/typescript.mjs",
      "shiki/langs/json.mjs",
      "shiki/langs/bash.mjs",
      "shiki/langs/css.mjs",
    ],
  },
  plugins: [
    tailwindcss(),
    sveltekit({ adapter: adapter({ fallback: "index.html" }), preprocess: vitePreprocess() }),
  ],
  test: {
    name: "pwa",
    include: ["test/**/*.test.ts"],
    exclude: ["test/shell.test.ts"],
    setupFiles: ["./test/setup.ts"],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" }],
    },
  },
});
