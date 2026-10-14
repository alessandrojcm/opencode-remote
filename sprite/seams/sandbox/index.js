// @remote-opencode/sandbox: the local implementation. Every path is on this
// machine, so a plugin written against this package runs unchanged under stock
// OpenCode. remote-opencode's server provides the same module name with a routed
// implementation (remote: true for a Project's directory on its Sandbox).
import { createSandbox, localBackend } from "./core.js"

export function sandbox(directory) {
  return createSandbox(directory, () => localBackend)
}
