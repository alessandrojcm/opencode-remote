import { defineConfig } from "vite-plus";

// Resource-creating opt-in acceptance: creates one Sprite through the real lifecycle, then
// destroys it. Separate from the suites that use an existing Sandbox.
export default defineConfig({
  test: {
    name: "brain-live-lifecycle",
    include: ["test/live/lifecycle.ts"],
    testTimeout: 60000,
    hookTimeout: 1_800_000,
  },
});
