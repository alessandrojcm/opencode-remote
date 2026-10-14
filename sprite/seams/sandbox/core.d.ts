import type { Entry, ExecOptions, Execution, Sandbox, Stat } from "./index.js"

/** The machine that holds a path. Paths are absolute; `exec` gets an argv and an absolute cwd. */
export interface Backend {
  readonly host: string
  readonly remote: boolean
  readonly read: (file: string) => Promise<Uint8Array>
  readonly write: (file: string, bytes: Uint8Array) => Promise<void>
  readonly list: (directory: string) => Promise<Entry[]>
  readonly stat: (file: string) => Promise<Stat>
  readonly exec: (argv: readonly string[], options: ExecOptions & { readonly cwd: string }) => Execution
}

export declare const localBackend: Backend
export declare function createSandbox(directory: string, backendFor: (absolutePath: string) => Backend): Sandbox
