/**
 * `@remote-opencode/sandbox`: the files and processes of the machine that holds a directory.
 *
 * This published copy is the local implementation (`remote: false`), so a plugin written
 * against it runs unchanged under stock OpenCode. The remote-opencode Brain resolves the same
 * module name to a routed implementation in which a Project's directory lives on its Sandbox.
 */
import { createSandbox, localBackend, type Sandbox } from "./core.ts";

export type { Entry, EntryType, ExecOptions, Execution, RunResult, Sandbox, Stat } from "./core.ts";

export function sandbox(directory: string): Sandbox {
  return createSandbox(directory, () => localBackend);
}
