import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite-plus";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { Schema } from "effect";
import { playwright } from "vite-plus/test/browser-playwright";
import { devGatewayProxy } from "../tooling/dev-proxy.ts";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  optimizeDeps: {
    include: [
      "@opencode/client/effect",
      "@pierre/diffs",
      "@shadcn-svelte/primitives/message-scroller",
      "bits-ui",
      "@wterm/dom",
      "@wterm/ghostty",
      "effect/http",
      "effect/testing",
      "dompurify",
      "marked",
      "shiki/core",
      "shiki/engine/javascript",
      "shiki/themes/github-light.mjs",
      "shiki/themes/github-dark.mjs",
      "shiki/langs/javascript.mjs",
      "shiki/langs/typescript.mjs",
      "shiki/langs/json.mjs",
      "shiki/langs/bash.mjs",
      "shiki/langs/css.mjs",
    ],
  },
  plugins: [
    devGatewayProxy(process.env.PWA_DEV_GATEWAY_URL),
    {
      name: "optional-lazy-assets",
      resolveId(id) {
        if (id === "virtual:optional-lazy-assets") return "\0virtual:optional-lazy-assets";
      },
      load(id) {
        if (id !== "\0virtual:optional-lazy-assets") return;

        const manifest = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Record(
              Schema.String,
              Schema.Struct({
                file: Schema.String,
                src: Schema.optional(Schema.String),
                assets: Schema.optional(Schema.Array(Schema.String)),
                css: Schema.optional(Schema.Array(Schema.String)),
                imports: Schema.optional(Schema.Array(Schema.String)),
                dynamicImports: Schema.optional(Schema.Array(Schema.String)),
                isEntry: Schema.optional(Schema.Boolean),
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

        const reachable = (roots: string[], includeDynamic: boolean) => {
          const seen = new Set<string>();
          const files = new Set<string>();
          const pending = [...roots];

          while (pending.length) {
            const key = pending.pop()!;

            if (seen.has(key)) continue;
            seen.add(key);
            const entry = manifest[key];

            if (!entry) throw new Error("Missing client manifest dependency");

            for (const file of [entry.file, ...(entry.assets ?? []), ...(entry.css ?? [])])
              files.add(file);
            pending.push(
              ...(entry.imports ?? []),
              ...(includeDynamic ? (entry.dynamicImports ?? []) : []),
            );
          }

          return files;
        };

        const entries = Object.entries(manifest);

        const shellFiles = reachable(
          entries.flatMap(([key, entry]) => (entry.isEntry ? [key] : [])),
          false,
        );

        const optionalRoots = entries.flatMap(([key, entry]) =>
          entry.src?.includes("/@wterm/") ||
          entry.src === "src/lib/session/terminal-renderer.ts" ||
          entry.src?.includes("/@pierre/") ||
          entry.src === "src/lib/session/highlight.ts"
            ? [key]
            : [],
        );

        if (!optionalRoots.length) throw new Error("Optional assets missing from client manifest");
        const optionalFiles = reachable(optionalRoots, true);

        // Never remove a chunk shared with the initial route. Only optional renderer/grammar
        // dependencies are deferred, so installing the phone shell does not fetch every language.
        return `export default ${JSON.stringify([...optionalFiles].flatMap((file) => (shellFiles.has(file) ? [] : [`/${file}`])))}`;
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
