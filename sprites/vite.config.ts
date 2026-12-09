import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    // Declarations for src/ only: with tsconfig.json's test/ files in the program, the build
    // also wrote .d.ts files beside the tooling modules the live smoke imports (tsconfigRaw's
    // include did not narrow it; a separate tsconfig does).
    dts: { tsconfig: "tsconfig.build.json" },
  },
  test: { name: "sprites", include: ["test/**/*.test.ts"] },
});
