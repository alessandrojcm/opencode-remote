# Contracts

`@remote-opencode/contracts` holds runtime-neutral definitions shared by the
[PWA](../pwa/README.md), [Worker](../worker/README.md) and
[Brain](../brain/README.md). It is a private workspace library, not a service.

## Current implementation

The package exports `Health` for scaffold health responses and RPC conventions
(`Rpc`, `ProjectArgument`, `brainDirectory`), plus the feature RPCs their tickets
added. `brain-push.ts` carries the push contract's schemas: the endpoint allowlist, Sign-in id,
subscription and encrypted payload ([push delivery](../docs/push-delivery.md)).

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

Define methods with the pinned OpenCode `Rpc.define` (re-exported from
`@opencode/schema/rpc`) and native Effect Schema input/output/error values.
Project-scoped inputs spread `ProjectArgument.fields`; the explicit `project`
argument is independent of the control Location, which is always `/srv/brain`.
Use JSON-compatible codecs requiring no runtime services. Use the Effect client
for native Effect Schema definitions, not the Promise client's portable-only RPC
subclient. Contracts do not register plugins or authorize gateway routes.

The Worker's server-side `BrainRpc` service adds private Sprite auth separately
from OpenCode's password. Its safe foundation errors deliberately omit upstream
messages/data; feature-specific error handling belongs with feature RPCs. Never
include management credentials in a browser contract.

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
