import { relative } from "node:path";
import { defineRule, eslintCompatPlugin } from "vite-plus/lint/plugins";

const testFilename = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

const testRunners = new Set([
  "vite-plus/test",
  "vite-plus/test/browser",
  "vitest",
  "@vitest/browser",
  "vitest-browser-svelte",
  "@playwright/test",
  "@jest/globals",
  "node:test",
]);

const requireTestDirectory = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep tests in their owning workspace's test/ directory." },
    messages: {
      misplaced: "Move this test or test-only helper into its owning workspace's test/ directory.",
    },
  },
  create(context) {
    const path = relative(context.cwd, context.filename).replaceAll("\\", "/");
    const inTestDirectory = path.startsWith("test/") || /^[^./][^/]*\/test\//u.test(path);
    const namedTest = testFilename.test(path);

    return {
      Program(node) {
        if (!inTestDirectory && namedTest) context.report({ node, messageId: "misplaced" });
      },
      ImportDeclaration(node) {
        if (inTestDirectory || namedTest) return;

        const source = node.source.value;

        if (testRunners.has(source) || source.startsWith("@vitest/browser/")) {
          context.report({ node, messageId: "misplaced" });
        }
      },
    };
  },
});

export default eslintCompatPlugin({
  meta: { name: "repo" },
  rules: { "require-test-directory": requireTestDirectory },
});
