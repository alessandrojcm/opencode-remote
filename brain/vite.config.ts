import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: [
    {
      entry: ["src/index.ts", "src/sandbox-module.ts"],
      platform: "node",
      dts: false,
    },
    {
      // Runs on Sandboxes, which have node but none of the Brain's packages: bundle everything.
      entry: { "fs-agent": "src/files/fs-agent.ts" },
      platform: "node",
      dts: false,
      minify: true,
      deps: { alwaysBundle: [/./], onlyBundle: false },
      clean: false,
    },
  ],
  test: { name: "brain", include: ["test/**/*.test.ts"], testTimeout: 30000 },
});
