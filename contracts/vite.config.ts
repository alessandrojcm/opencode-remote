import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: { entry: ["src/index.ts"], dts: true },
  test: { name: "contracts", include: ["test/**/*.test.ts"] },
});
