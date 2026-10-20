import { createSandbox, localBackend, type Backend } from "@remote-opencode/sandbox/core";
import type { Sandbox } from "@remote-opencode/sandbox";

/**
 * The module plugins get for `import { sandbox } from "@remote-opencode/sandbox"` on the Brain.
 * The plugin runtime hook resolves that specifier to this file, so plugins and the server share
 * one instance; the server installs the router-backed backend selection at boot.
 */
export const moduleURL = import.meta.url;

let backendFor: (file: string) => Backend = () => localBackend;

export function installSandboxBackends(select: (file: string) => Backend) {
  backendFor = select;
}

export function sandbox(directory: string): Sandbox {
  return createSandbox(directory, (file) => backendFor(file));
}

export type {
  Entry,
  EntryType,
  ExecOptions,
  Execution,
  RunResult,
  Sandbox,
  Stat,
} from "@remote-opencode/sandbox";
