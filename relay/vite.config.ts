import { defineConfig } from "vite-plus";

export default defineConfig({
  // One self-contained file for the Fly image: dependencies are bundled, so the image needs only Node.
  pack: {
    entry: ["src/main.ts"],
    platform: "node",
    dts: false,
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
  },
  test: { name: "relay", include: ["test/**/*.test.ts"] },
});
