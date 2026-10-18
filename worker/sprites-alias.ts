import { fileURLToPath } from "node:url";
import type { Plugin } from "vite-plus";

/** Resolve only the SDK's metadata module; never shim node:module globally. */
export function spritesMetadataAlias(): Plugin {
  return {
    name: "sprites-workerd-metadata",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./client-signals.js" && importer?.includes("/@fly/sprites/dist/"))
        return fileURLToPath(new URL("../sprites/src/metadata.ts", import.meta.url));
    },
  };
}
