# PWA

`@remote-opencode/pwa` is the browser application: a Svelte 5/SvelteKit static
SPA served by the [gateway Worker](../worker/README.md). It has no SvelteKit
application server.

## Current implementation

- A scaffold page stating that no Brain is connected.
- Client-only rendering (`ssr = false`) and `adapter-static`, producing `build/`
  with an `index.html` SPA fallback.
- Svelte compiler/type checks that fail on warnings.
- shadcn-svelte (Vega/neutral), Tailwind CSS 4 and locally hosted Inter, with
  global light/dark tokens in `src/routes/layout.css` and a generated Button.
- Vitest Browser Mode with headless Playwright Chromium; Button interaction tests
  exercise clicks, keyboard focus/activation and disabled state in a real browser.

The package does not yet implement sign-in, Project/Session screens, live updates,
a service worker, offline caching or notifications. Its name describes the
intended product; the current shell is not an installable offline PWA.

## Responsibilities and boundaries

The application will use `@opencode/client` for OpenCode operations and shared
[contracts](../contracts/README.md) for Brain product RPC. Effect services own
transport/lifecycle behaviour; thin `.svelte.ts` adapters expose reactive state
to components. Keep gateway/Sprites credentials and backend business rules out
of browser code.

Do not add server routes or remote functions to this static application, or
import implementation code from `brain/` or `worker/`. Read the
[frontend conventions](../docs/agents/frontend-quality.md) before adding UI.

## Local commands

Run these from the repository root after the [initial setup](../README.md#setup):

```sh
mise exec -- pnpm run build
mise exec -- pnpm --filter @remote-opencode/pwa dev
mise exec -- pnpm --filter @remote-opencode/pwa typecheck
mise exec -- pnpm --filter @remote-opencode/pwa typecheck:watch
mise exec -- pnpm --filter @remote-opencode/pwa test:install
mise exec -- pnpm --filter @remote-opencode/pwa test
mise exec -- pnpm --filter @remote-opencode/pwa test:watch
```

The initial build emits shared contracts before consumers need them. The dev
server provides live Svelte updates. The Worker instead serves the **built** PWA;
rebuild to update that shell. Integrated gateway/frontend HMR is not wired yet.

Install Chromium once after dependency installation (and again when Playwright
changes). Linux CI uses `playwright install --with-deps chromium` to install OS
libraries too. Root `pnpm run verify` includes the PWA browser project alongside
the existing Worker, Brain, contracts and tooling checks. Tests in `src/` or
`test/` named `*.test.ts` run in Chromium, not JSDOM. The setup loads the app CSS
and `vitest-browser-svelte` with automatic component cleanup; use its `render`,
`vite-plus/test/browser` interactions and `expect.element` assertions.

## UI components

Import the initial component with
`import { Button } from "#lib/components/ui/button/index.js"`.
SvelteKit 3 uses package subpath imports (`#lib/*`), not the legacy `$lib` alias.
Add further primitives from the repository root:

```sh
mise exec -- pnpm dlx shadcn-svelte@1.7.0 add dialog -c pwa --no-deps-install
```

The CLI reads `pwa/components.json`. Pin any dependencies it adds exactly with
`pnpm --filter @remote-opencode/pwa add -D -E <package>@<version>`, then run
`mise exec -- pnpm run verify`. Components live in `src/lib/components/ui/`;
the preset CSS is imported by the root layout. The `.dark` class activates the
dark tokens; a theme preference controller is not implemented yet.
