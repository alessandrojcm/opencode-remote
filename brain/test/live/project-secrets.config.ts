import { defineConfig } from "vite-plus";

// Two-Sandbox opt-in acceptance, separate from the one-Sandbox transport suite.
export default defineConfig({
  test: {
    name: "brain-live-project-secrets",
    include: ["test/live/project-secrets.ts"],
    testTimeout: 180000,
  },
});
