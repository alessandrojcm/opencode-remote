# Ticket 26 toolchain verification

> **2026-12-07:** the PWA workspace was removed ([ADR 0005](adr/0005-stock-opencode-clients-through-cloudflare-one.md)). PWA, SvelteKit and Browser Mode entries below are historical.

Verified locally on macOS arm64, 2026-10-18. CI is configured but has not run on
GitHub because this changeset has not been pushed.

## New-project flow

The repository had no application manifest, lockfile or product build. Read
Vite+'s `llms-full.txt`, Getting Started, Create, Upgrade and Monorepo guides.
Used Node 24.18.0 through mise and the local CLI flow:

```sh
mise exec -- npx --yes --package=vite-plus@1.3.0 vp help create
mise exec -- npx --yes --package=vite-plus@1.3.0 vp create vite:monorepo \
  --directory .scratch/toolchain-26-scaffold --package-manager bun \
  --no-agent --no-editor --no-git --no-hooks --no-interactive
```

Generated into a fresh directory, then adapted its workspace manifest, config
and scripts without replacing existing research/configuration files. Moved the
transient template outside the repo afterward. Replaced its default Bun version
with a mise-managed pin initially. No global Vite+ installation was present.

The commands above are historical bootstrap evidence, not the current install
workflow. The User subsequently chose Node for the Brain and tooling, and pnpm
for packages (2026-10-18). `pnpm-workspace.yaml` and `pnpm-lock.yaml` replace the
Bun workspace/lockfile. Use `mise exec -- pnpm install --frozen-lockfile` for
checkouts. The previous node_modules layout was archived before reinstalling
with pnpm; no global Bun installation was removed.

## Versions

| Component | Exact version |
| --- | --- |
| Node / pnpm | 26.12.0 / 12.14.0 |
| Vite+ | 1.3.0 |
| Bundled Vite / Rolldown | 8.3.4 / 1.2.14 |
| Bundled Vitest / tsdown | 5.0.5 / 0.23.1 |
| SvelteKit / Svelte / adapter-static | 3.1.0 / 5.57.2 / 4.0.0 |
| Cloudflare Vite / Vitest plugins | 1.64.0 / 1.4.4 |
| Wrangler | 4.151.1 |
| OpenCode (`@opencode/*`) | 2.5.0 (2026-12-09; was 2.1.2) |
| Effect / platform-node | 4.1.0 / 4.1.0 (was 4.0.1) |
| Alchemy | 2.0.0-beta.83 |
| TypeScript | 7.0.2 (was 6.0.3; see [TypeScript 7](#typescript-7)) |

`vp toolchain` reports bundled versions. Vite is aliased to matching Vite+ core
and Vitest overridden to its bundled version. Effect matches OpenCode's exact
dependency/peer version, verified against installed metadata.

## Results and integration details

### Verification tool installation

Product verification needs the pinned structural-search CLI and fnox, not only
Node/pnpm. CI verify/version jobs install all four through mise. The publication
PTY regression also uses the system `python3` and `script` utilities available on
the development host and Ubuntu runner image; these are test dependencies, not agent runtime
dependencies.

Keep fnox on the explicit `github:jdx/fnox` backend and select only its CLI
archives, as configured in `mise.toml`. The unqualified Packslip backend under
mise 2026.10.21 selected `skills/fnox/SKILL.md` from fnox 1.43.0 in run
40721240593 instead of a runnable binary. The repository pins the locally
verified fnox 1.40.0 and checks `fnox --version` before CI verification; upgrading
must verify the actual binary on both platforms, not just a successful install.
The [mise GitHub backend documentation](https://mise.jdx.dev/dev-tools/backends/github.html)
defines the alias and archive matching options. No download/provenance checks
are disabled.

### Historical scaffold checks

- `pnpm install --frozen-lockfile && pnpm run verify` passed in a separate clean
  directory without copied node_modules, generated types, build output, local
  secrets or task cache. Nineteen tests execute, none skipped; placeholder-copy
  assertions are not part of the suite.
- `vp -C contracts pack` emits `.mjs`/`.d.mts`; package exports match. Typed
  application imports and a Node consumer exercise the emitted package.
- `vp -C pwa build` produces the static SPA. SvelteKit 3 requires configuration
  in `sveltekit({...})`, `extends: "$app/tsconfig"` and `$app/types`. The former
  `svelte.config.js` shape is rejected. No replacement tool or migration
  compatibility settings were needed.
- `vp -C worker build` works. The Cloudflare plugin ignores the input Wrangler
  `assets.directory` for its client build; Vite's `publicDir: "../pwa/build"`
  includes the built shell in generated output. A deep-link test guards this.
- `vp test run` executes Svelte rendering, workerd's user agent/handler, signed
  and rejected JWTs, Brain Effect handlers and the built Brain over Node HTTP.
- A separate Node process embeds `@opencode/server/fetch` against a temporary
  database with network model fetches disabled and isolated HOME/XDG directories.
  It creates its SQLite database, rejects an unauthenticated request with 401,
  serves authenticated `/api/info` with 200 and the pinned version, and closes its Effect
  scope. This verifies Node embedding, not the later routed Brain implementation.
- The version-checker test changes the client version in an isolated fixture
  and asserts the CLI used by CI exits 1 with a mismatch diagnostic.
- `vp -C worker dev --host 127.0.0.1 --port 8787` starts. HTTP probes observed
  503 when unconfigured, 401 without a token, 200 with a signed test token and
  a 200 SPA navigation response after asset wiring.
- `vp -C pwa dev --host 127.0.0.1 --port 5173` starts and serves app HTML, 200.
- `vp check` passes without warnings. Explicit typechecks include Svelte
  diagnostics and generated Worker types.
- The anti-slop follow-up pins `@oxlint/plugins@1.88.0` to Vite+'s Oxlint,
  enables generic/Effect rules and Svelte formatting, and fails PWA compiler
  warnings. See [frontend quality](agents/frontend-quality.md) for the sibling
  project comparison, integration tests and scope limits.
- The final PWA setup adds shadcn-svelte 1.7.0 (Vega/neutral), Tailwind 4.3.3
  and Vitest Browser Mode with Playwright Chromium. The suite now executes 22
  tests, including Button click, keyboard focus/activation and disabled-state
  behaviour; no JSDOM environment is installed. CI installs Chromium and its
  Linux system dependencies before running verification. This follow-up passes
  local frozen-lockfile installation and full verification; GitHub execution
  remains unverified until pushed.
- Local `pnpm exec alchemy --help` works with `@effect/platform-node`. No
  reconciliation/deployment was run.

pnpm requires explicit build-script approval: `allowBuilds` names the native
watcher, esbuild, workerd and tree-sitter dependencies, rather than permitting
all dependency scripts. No script is disabled to make verification pass.

Initial pnpm resolution selected `@effect/platform-node-shared@4.0.5`, whose
`effect/Path.make` import does not exist in pinned Effect 4.0.1. The workspace
pins node-shared and the transitive Effect SQL adapters alongside Effect at
4.0.1. This fixes the real Alchemy import failure without upgrading OpenCode's
Effect peer independently.

`pnpm peers check` reports the Vite+ alias's package version (1.3.0) against
plugins' upstream Vite 8 ranges; `vp toolchain` reports actual Vite 8.3.4 and the
builds/runtime tests exercise it. It also reports transitive `bun-ffi-structs`
declaring TypeScript `^5`, while SvelteKit 3 requires TypeScript 6. The scaffold
uses 6.0.3. These metadata warnings are not suppressed; no peer-range overrides
or tool replacements were used to hide them. OpenCode still distributes Bun
adapters as dependencies, but the selected runtime and embedded smoke are Node.

## OpenCode 2.5.0 and TypeScript 7

Bumped 2026-12-09. Every `@opencode/*` 2.5.0 package (core, server, util, plugin, schema, ai,
client, codemode, protocol, simulation, plugin-browser) pins `effect` at exactly 4.1.0, and core,
server and util pin `@effect/platform-node`, `@effect/platform-node-shared` and the
`@effect/sql-sqlite-*` adapters at 4.1.0, so the workspace Effect pins and overrides stay at 4.1.0.
pnpm's minimum release age would hold back the same-day OpenCode release, so
`pnpm-workspace.yaml` excludes exactly the 2.5.0 packages. The Brain's internals audit is in
[brain/README.md](../brain/README.md#opencode-internals-audit).

### TypeScript 7

TypeScript 7.0 is the native compiler and ships no JavaScript compiler API until 7.1: its
`typescript` main export is only `lib/version.cjs`, plus `unstable/*` entries that drive the native
binary. [The 7.0 announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0)
publishes `@typescript/typescript6` to re-export the 6.0 API side by side. Results per tool:

- `tsc -p` in every workspace and `tooling/` runs 7.0.2. Worker pins `typescript` itself, since its
  `typecheck` runs `tsc`.
- `vp pack` dts: Vite+ 1.5.0's bundled tsdown selects its `tsgo` generator when TypeScript 7.0 is
  installed and runs the 7.0.2 binary (`lib/getExePath.js`). It logs "TypeScript 7.0 does not yet
  have a stable API and is experimental"; the emitted `.d.mts` files typecheck in their consumers.
- `vp check` type-aware lint and type checking use `oxlint-tsgolint` (7.0.2005), which bundles its
  own compiler and does not read the workspace `typescript`.
- `@effect/openapi-generator` 4.1.0 does not depend on `typescript`.
- Worker Vitest/workerd tests do not load `typescript`.
- Exception: the Brain's plugin guard (`brain/src/plugins/guard.ts`) parses plugin sources at
  runtime with `ts.createSourceFile`. It imports `@typescript/typescript6` (6.0.2), a Brain
  runtime dependency, while the Brain's `typescript` 7.0.2 is a devDependency. Move the guard back
  to `typescript` once 7.x exposes a stable parser API.

`pnpm peers check` still reports `capnp-es` (`^5.7.3 || ^6.0.0`) and `bun-ffi-structs` (`^5`)
peers against TypeScript 7. `capnp-es` imports `typescript` only from its `compiler` entries,
not the root entry Alchemy's Cloudflare runtime imports; `bun-ffi-structs` ships no `typescript`
import.

## Deferred

Production Access/deployment (33), Sprites/RPC foundations (30), production
OpenCode routing/boot (31), PWA services/stores/UI (34), service-worker/push behaviour and
integrated gateway/frontend HMR remain later work.

## Worker warm-module replies

The Worker Vitest pool wraps the Cloudflare pool's optional `fetchWarmModules` replies with a conservative size budget. Workerd limits WebSocket messages to 32 MiB; filesystem-cache entries are inlined by the Cloudflare pool, and aliases count separately. Entries over the budget are fetched normally on demand. This does not disable or clear the filesystem cache. Reassess this adapter when upgrading Vitest or the Cloudflare pool, whose RPC and cache representation it follows.

The adapter regression simulates a subsequent ordinary fetch at the pool seam; it does not itself observe workerd issuing that fetch. The Worker-plus-tooling run exercises workerd with the adapter and warmed graph, but does not trace which prefetch entries were omitted or fetched lazily.
