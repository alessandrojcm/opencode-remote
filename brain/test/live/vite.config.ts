import { defineConfig } from "vite-plus";

// Opt-in live suites: never part of the workspace test projects. `pnpm --filter
// @remote-opencode/brain test:live` with BRAIN_LIVE_SANDBOX set; see brain/README.md.
export default defineConfig({
  test: {
    name: "brain-live",
    include: [
      "test/live/sandbox-contract.ts",
      "test/live/spawner.ts",
      "test/live/fs-agent.ts",
      "test/live/watcher.ts",
      "test/live/network.ts",
    ],
    testTimeout: 60000,
  },
});
