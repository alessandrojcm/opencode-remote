# Install and launch the pinned fs agent through `SandboxFsAgent`

Type: task
Status: open
Blocked by: 52
Slice: A
Spec: [§4](../spec.md#4-projects-and-sandbox-lifecycle)

## Outcome

One `SandboxFsAgent` service installs and launches the pinned fs agent on a Sandbox, and the Brain no longer uploads the agent.

## Decision (User, 2026-10-20, after a design-it-twice review of `brain/src/files/agent.ts`)

- Sandboxes pull the fs agent package that ticket 52 publishes. Base setup installs it, and every launch installs it if it's missing. The Brain never uploads it.
- **The install identity is the exact npm version.** Published npm versions never change, so a fix to the agent ships as a new version even when the messages stay the same. The protocol version is only a startup compatibility check.
- Rejected:
  - **Uploading on every connect** (the current approach). It needs a brittle lookup for the bundle relative to `import.meta.url`.
  - **Pushing only when the agent is missing.** The agent's stdin carries RPC, which forces an exit-code handshake plus a separate upload.
  - **Putting the version in the Sandbox's name.** Sandboxes outlive versions, and the name is routing identity.
  - **Keying installs by protocol version alone.** Agent fixes would never ship.
- **Consequences.** Sandboxes need `npm` and access to the registry. The package must be published before a Brain that pins it is released. Old versions pile up on long-lived Sandboxes; cleaning them up is deferred.

## Scope

Interface, as agreed in design review:

```ts
class SandboxFsAgent extends Context.Service<SandboxFsAgent, {
  /** Base setup and Reset. Idempotent, atomic, safe alongside launch. */
  install(sandbox: string): Effect<void, FsAgentInstallError>;
  /** Install if missing, exec, confirm the agent's protocol version, then hand back its stdio. */
  launch(sandbox: string, options: { stdin: Stream<Uint8Array> }):
    Effect<ChildProcessHandle, FsAgentInstallError | FsAgentLaunchError, Scope>;
}>() {
  /** `pkg`: the registry name@version in production, an `npm pack` tarball in tests and dev. */
  static layer(pkg: FsAgentPackage): Layer<SandboxFsAgent, never, SandboxTransports>;
}
```

- `launch` is one shell line on the Sandbox: install into `~/.local/lib/remote-opencode/fs-agent/<version>/` if missing, then `exec node`. Install failures exit with a reserved code before `exec`, so they map to `FsAgentInstallError`.
- Installs go to a temporary directory and are renamed into place. Two installers racing on the same version must both finish with a complete install. Plain `mv` into an existing directory nests it inside, so check what the rename actually did.
- `launch` waits for the agent's startup report before the RPC client sees the stream. A protocol mismatch, or an exit before the report, is a `FsAgentLaunchError`; neither may become a retried `SocketOpenError`.
- `agent.ts` keeps only the RPC client over `launch`. Remove `findAgentBundle`, `agentBundle`, `upload` and the `/tmp` path. Update `server.ts` and `brain/README.md`.
- Expose `install` for ticket 37's base setup. Base setup itself stays in ticket 37.

## Acceptance

- [ ] One contract test runs against the local and fake-ssh transports and covers: a first launch that installs; a second launch that doesn't reinstall; concurrent `install` and `launch`; a pin change that installs alongside the old version; install failure versus launch failure; reconnecting after startup.
- [ ] `node src/index.ts` (source mode) starts the Brain without a prior `dist` lookup.
- [ ] A real Sprite installs from the registry. Prove it in the opt-in live smoke, not in normal tests.
- [ ] Verify that Sandboxes have `npm` on `SANDBOX_PATH` and can reach the registry, or record what base setup must add.

## References

[publish](52-publish-fs-agent-package.md), [Project creation](37-project-creation-and-blueprints.md), `brain/src/files/agent.ts`.
