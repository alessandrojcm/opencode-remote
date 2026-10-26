# Frontend quality conventions

Reference reviewed: sibling `../dhc-dashboard`, specifically
`apps/web/package.json`, `.oxfmtrc.json`, `.oxlintrc.json`, `tsconfig.json`,
`vite.config.ts`, and `docs/agents/{commands,notes,anti-patterns}.md`.
The sibling was read only; its application/backend choices were not copied.

## Checks and formatting

- Run `mise exec -- pnpm run verify` from the root. Package typechecks run before
  lint so SvelteKit's generated declarations and Worker types exist.
- Use `svelte-kit sync` followed by `svelte-check` for the PWA, not raw `tsc` on
  component sources. Warnings fail the PWA typecheck, including compiler
  accessibility warnings. Watch with
  `mise exec -- pnpm --filter @remote-opencode/pwa typecheck:watch`.
- Keep `$app/tsconfig` and `$app/types`; prefer package subpath imports when
  introducing reusable `src/lib` modules rather than adding tsconfig aliases.
- Oxfmt owns formatting through Vite+. Svelte formatting is **opt-in** and is
  explicitly enabled in the root `fmt.svelte` block, preserving section order
  and leaving script/style bodies unindented, as in the sibling. Existing
  repository indentation remains unchanged; no competing formatting preset.
- Oxlint checks `.svelte` script blocks; it does not replace compiler checks of
  markup, CSS and accessibility. Lint excludes installed agent assets and the
  vendored plugin; formatting uses the same exclusions. `.github` is not broadly
  ignored as agent tooling.

## New Svelte code

- Use Svelte 5 runes, typed `$props`, snippets and event attributes such as
  `onclick`; prefer `$derived`/`$derived.by` for computed values over effects that
  copy state. Plain variables suffice for nonreactive values.
- Keep components thin. The agreed app runtime/services own transport and Effect;
  `.svelte.ts` adapters expose reactive state. Do not copy the sibling's TanStack
  Query layer or put Effect programs directly in components.
- Use block-bodied handlers when mutating rune-backed state. Prefer keyed lists
  with stable entity identifiers, semantic markup, labelled controls, and shared
  accessible UI primitives over ad hoc interactive elements.
- The PWA is static and client-only. Do not copy the sibling's Phoenix/SvelteKit
  server remote functions, server hooks, database access or auth bypasses.
- When service-worker code arrives, give it a separate TS project extending
  `$app/tsconfig/service-worker`; it is intentionally excluded from the app
  tsconfig. The shell worker lives in `pwa/src/service-worker/`; the PWA typecheck
  checks that TS project too, and `pwa-shell` exercises its built output in Chromium.

## Tests and lint rules

PWA tests run in Vitest Browser Mode with Playwright Chromium (including root
verification), not a simulated DOM. Install Chromium with the PWA's
`test:install` script before running tests; Linux CI also installs system
dependencies. Use `vitest-browser-svelte` and the app CSS from `test/setup.ts`,
injected service boundaries rather than module mocks, and behavioural assertions
for interactive components and rune controllers. A passing component test does
not prove notification delivery or end-to-end navigation.

shadcn-svelte is configured in `pwa/components.json` with the Vega/neutral preset
and SvelteKit 3 package imports (`#lib/*`). Generate primitives into
`src/lib/components/ui/`; keep Tailwind tokens in `src/routes/layout.css`.
The CLI writes dependency ranges: convert new dependencies to exact pins before
verification. See the [PWA commands](../../pwa/README.md#ui-components).
Keep exported variant builders and prop types in sibling `.ts` modules, as in
Button's `button-variants.ts`: Oxlint's raw TypeScript check cannot resolve named
exports from `.svelte` module scripts, even when `svelte-check` accepts them.

Generic anti-slop rules, the native accumulating-spread rule, and the opt-in
Effect rules are all enabled at error severity. Native CLI integration tests
exercise generic rules in Svelte scripts, Effect tag handling, unsafe dictionary
intersections and stable Svelte formatting. The version check keeps
`@oxlint/plugins` aligned with Vite+'s bundled Oxlint.

The separate local `repo/require-test-directory` rule in
`tooling/oxlint/test-layout.ts` requires test/spec files and modules importing
known test runners to live under their workspace's `test/`. It runs at error
severity in root verification; CLI integration tests cover rejected locations,
allowed nested tests/setup helpers, and the browser-provider config import.
Arbitrary test-only helpers and live scripts without these markers still need
placement review. File moves are not autofixed. Keep this repository-specific
rule separate from the vendored anti-slop plugin.

Vendored source and local adaptations are recorded in
[`tooling/oxlint/anti-slop/UPSTREAM.md`](../../tooling/oxlint/anti-slop/UPSTREAM.md).
Effect import rules resolve relative project imports, not package aliases;
reducer rules detect supported patterns, not every possible quadratic reducer.
