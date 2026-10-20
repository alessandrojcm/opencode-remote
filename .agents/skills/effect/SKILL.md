---
name: effect
description: Write, review or look up Effect v4 code in this repo (services, Layers, Schema, Streams, platform APIs). Use before adding or changing Effect code in brain, sprites, worker or contracts, or when unsure how an Effect API behaves.
---

# Effect

1. Read [the Effect architecture rules](../../../docs/agents/effect-architecture.md): seams, Effect
   throughout, and the boundary marker. `pnpm run lint:effect` enforces part of them.
2. Look up every API in the installed version, never from memory or older examples. Effect v4
   renamed much of v2/v3 (`Context.Service`, `Schema.TaggedError`, `Config.Redacted`,
   `effect/process`):
   - `node_modules/effect/AGENTS.md`: Effect's own guide to writing Effect code, services, errors,
     resources, streams and tests.
   - `node_modules/effect/ai-docs/src/`: runnable examples by topic, such as
     `01_effect/03_services`, `09_testing`, `50_http-client`, `51_http-server` and
     `60_child-process`.
   - `node_modules/effect/src/` and `brain/node_modules/@effect/platform-node/src/`: exact
     signatures and behaviour.
3. Copy the nearest existing pattern before inventing one. `SandboxFiles`
   (`brain/src/files/`) is the seam with several backends. The `opencode` project reference
   (`packages/core/src`) shows how the embedded server composes services; follow this repo's rules
   where they are stricter.

## House style

- Use `Effect.gen` inline and `Effect.fn("Service.method")` for reusable functions and service
  methods; `Effect.fnUntraced` on hot paths. A function that only wraps `Effect.gen` is a smell.
- Define services as
  `class X extends Context.Service<X, XInterface>()("@remote-opencode/X")`, with
  `static readonly layer` and an alternative such as `static readonly layerTest`, returning
  `X.of({ ... })`.
- Bind each service to a named variable (`const files = yield* SandboxFileBackend`) before calling
  its methods.
- Fail with `Schema.TaggedError` classes: `return yield* new MissingRoute({ prefix })`.
- Keep synchronous parsing, validation and option building as plain functions; return an `Effect`
  only from code that performs effects.
- Validate external JSON once at the boundary with `Schema.fromJsonString(schema)`, then pass
  typed values inward.
