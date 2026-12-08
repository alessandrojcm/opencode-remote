import type { Plugin } from "vite-plus";

/** Resolve only the SDK's metadata module; never shim node:module globally. */
export declare function spritesMetadataAlias(): Plugin;
