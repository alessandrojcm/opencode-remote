import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: { entry: ["src/index.ts"], platform: "node", dts: false },
  test: { name: "brain", include: ["test/**/*.test.ts"] },
});
