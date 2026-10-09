import { kebabCase } from "lodash-es";

export default {
  id: "agent-native-plugin",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "agent_native_tool",
        description: "Agent-written native tool (revision v1).",
        input: {
          type: "object",
          properties: { phrase: { type: "string" } },
          required: ["phrase"],
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute(input) {
          const output = kebabCase(input.phrase);
          return { output, content: output };
        },
      });
    });
    await ctx.session.hook("context", (event) => {
      event.options.temperature = 0.1;
    });
    globalThis.__agentPluginProbe = {
      revision: "v1",
      setupAt: new Date().toISOString(),
      isolateMarker: globalThis.__brainIsolateMarker,
    };
  },
};
