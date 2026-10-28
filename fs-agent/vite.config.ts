import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: [
    {
      entry: ["src/index.ts"],
      platform: "node",
      deps: { alwaysBundle: [/glob/], onlyBundle: false },
    },
    {
      entry: { "fs-agent": "src/cli.ts" },
      platform: "node",
      dts: false,
      minify: true,
      legalComments: "inline",
      deps: { alwaysBundle: [/./], onlyBundle: false },
      clean: false,
    },
  ],
  test: { name: "fs-agent", include: ["test/**/*.test.ts"] },
});
