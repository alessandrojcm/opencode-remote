import type { ConfigRepoPaths } from "../src/config-repos/config-repos.ts";

export function recover(
  paths: ConfigRepoPaths,
  service: { readonly stop: () => void; readonly restart: () => void },
): readonly {
  readonly root: string;
  readonly branch: string;
  readonly stash: string | undefined;
}[];
