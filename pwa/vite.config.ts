import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite-plus";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { Schema } from "effect";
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
    {
      name: "terminal-lazy-assets",
      resolveId(id) {
        if (id === "virtual:terminal-lazy-assets") return "\0virtual:terminal-lazy-assets";
      },
      load(id) {
        if (id !== "\0virtual:terminal-lazy-assets") return;

        const manifest = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Record(
              Schema.String,
              Schema.Struct({
                file: Schema.String,
                src: Schema.optional(Schema.String),
                assets: Schema.optional(Schema.Array(Schema.String)),
              }),
            ),
          ),
        )(
          readFileSync(
            fileURLToPath(
              new URL(".svelte-kit/output/client/.vite/manifest.json", import.meta.url),
            ),
            "utf8",
          ),
        );

        const entries = Object.values(manifest).filter((entry) =>
          entry.src?.includes("/ghostty-web/"),
        );

        if (!entries.length) throw new Error("Ghostty asset missing from client manifest");

        return `export default ${JSON.stringify(entries.flatMap((entry) => [entry.file, ...(entry.assets ?? [])]).map((file) => `/${file}`))}`;
      },
    },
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
