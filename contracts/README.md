# Contracts

`@remote-opencode/contracts` holds runtime-neutral definitions shared by the
[PWA](../pwa/README.md), [Worker](../worker/README.md) and
[Brain](../brain/README.md). It is a private workspace library, not a service.

## Current implementation

The package exports one Effect Schema, `Health`, describing the scaffold health
responses: a `brain` or `worker` service with status `ok`. Tests accept valid
responses and reject an unknown service. This is not yet a product RPC contract.

Vite+ packages the library into:

- `dist/index.mjs`: ESM runtime exports.
- `dist/index.d.mts`: TypeScript declarations.

Package exports point to these emitted files, so build this package before
typechecking, testing or starting a consumer on a fresh checkout. The root
build orders workspace dependencies accordingly.

## Responsibilities and boundaries

Future product RPC definitions and their input/output/error schemas belong here.
Consumers should share those definitions rather than maintain independent
request/response types or handwritten clients for the same contract.

Keep definitions usable in a browser, Node and workerd. Do not import filesystem
APIs, Cloudflare bindings, credentials, server handlers or application state.
Implementations live in their owning runtime packages; generic helpers do not
belong here merely because multiple packages could use them.

OpenCode's own API remains described by its pinned upstream client/server
packages; this library must not duplicate those API definitions.

## Local commands

Run from the repository root after the [initial setup](../README.md#setup):

```sh
mise exec -- pnpm --filter @remote-opencode/contracts build
mise exec -- pnpm --filter @remote-opencode/contracts typecheck
mise exec -- pnpm --filter @remote-opencode/contracts test
```

Root `pnpm run verify` also checks consumers against the emitted package,
including a real Node import. Rebuild after changing contracts before running
consumers; a shared-contract watch workflow is not configured yet.
