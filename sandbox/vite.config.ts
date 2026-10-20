import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: { entry: ["src/index.ts", "src/core.ts"], platform: "node", dts: true },
  test: { name: "sandbox", include: ["test/**/*.test.ts"] },
});
