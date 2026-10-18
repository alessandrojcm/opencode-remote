# Brain

`@remote-opencode/brain` is the Node-hosted backend intended to embed unforked
OpenCode on a long-lived Brain Sprite. It will own Sessions and product state,
with each Project's code and execution routed to its separate Sandbox Sprite.

## Current implementation

- A Node HTTP scaffold bound to `127.0.0.1`, using port 4096 by default or `PORT`
  when supplied through the process environment.
- `/healthz` returns the shared schema-checked Brain health response. Other
  paths return 404.
- A Vite+ library build emitting `dist/index.mjs` and handler unit tests.
- An isolated authenticated OpenCode embedding probe in
  `test/embedded-smoke.ts`, exercised by the root tooling tests. It boots
  OpenCode on Node with a temporary SQLite database and checks server info and
  authentication without using the User's normal data/configuration.

The development server is **not yet an OpenCode server**. The embedding probe
demonstrates compatibility, not an implemented production boot path. Routed host
seams, product plugins/RPC, restart continuity and Sandbox lifecycle are later
implementation work.

## Responsibilities and boundaries

The Brain will embed the pinned `@opencode/server`, expose product plugin RPC,
and retain the product records and credentials described by the
[spec](../.scratch/remote-opencode/spec.md). Public contract definitions belong
in [contracts](../contracts/README.md), not in backend implementation modules.

The Brain must not become a checkout of Project code or execute Project commands
locally. Those operations belong to Sandboxes through the routed host seams.
The [Worker](../worker/README.md) is the browser-facing gateway, not a second
product database.

## Local commands

Run from the repository root after the [initial setup](../README.md#setup):

```sh
mise exec -- pnpm run build
mise exec -- pnpm --filter @remote-opencode/brain dev
```

The dev command runs TypeScript directly on Node with file watching. Shared
contracts must be built first. To run the emitted entrypoint instead:

```sh
mise exec -- node brain/dist/index.mjs
```

Use these for package checks:

```sh
mise exec -- pnpm --filter @remote-opencode/brain build
mise exec -- pnpm --filter @remote-opencode/brain typecheck
mise exec -- pnpm --filter @remote-opencode/brain test
```

The package test command covers handlers. Root `pnpm run verify` also exercises
the built server over HTTP and the isolated OpenCode embedding probe. No Sprite
is created or deployed by these commands.
