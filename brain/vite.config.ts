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
    // Brain plugins ship as their own files beside the server, so a release can hot-reload them.
    // One build per plugin: shared chunks would land in the plugin directory as non-plugins.
    {
      entry: {
        "brain-plugins/task": "src/brain-plugins/plugins/task.ts",
      },
      platform: "node",
      dts: false,
      clean: false,
    },
    {
      entry: { "brain-plugins/gateway": "src/brain-plugins/plugins/gateway.ts" },
      platform: "node",
      dts: false,
      clean: false,
    },
    {
      entry: { "brain-plugins/config": "src/brain-plugins/plugins/config.ts" },
      platform: "node",
      dts: false,
      clean: false,
    },
    {
      entry: { "brain-plugins/secrets": "src/brain-plugins/plugins/secrets.ts" },
      platform: "node",
      dts: false,
      clean: false,
    },
  ],
  test: { name: "brain", include: ["test/**/*.test.ts"], testTimeout: 30000 },
});
