import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite-plus";

export async function buildSpritesFixture(directory: string) {
  await build({
    configFile: false,
    ssr: { noExternal: true },
    logLevel: "error",
    build: {
      ssr: fileURLToPath(new URL("../../worker/test/fixtures/sprites-bundle.ts", import.meta.url)),
      outDir: directory,
      target: "esnext",
      rolldownOptions: { external: /^node:/, output: { entryFileNames: "worker.mjs" } },
    },
  });

  return readFile(resolve(directory, "worker.mjs"), "utf8");
}
