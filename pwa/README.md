# PWA

`@remote-opencode/pwa` is the browser application: a Svelte 5/SvelteKit static
SPA served by the [gateway Worker](../worker/README.md). It has no SvelteKit
application server.

## Current implementation

- A signed-in Project Session workspace on the pinned OpenCode V2 client: transcript,
  composer, interrupt, Session creation, permissions/questions and model/agent selection.
- One Effect `ManagedRuntime` in `src/lib/session/controller.svelte.ts`; transport and
  live-state services own I/O and thin rune state exposes Promise-facing actions.
- Initial authoritative fetch, visible-only global SSE, a capped ten-second reconnect
  backoff and a fresh snapshot after `server.connected`. Text deltas patch reconciled
  messages; events racing a read trigger another authoritative read without replaying
  potentially duplicated deltas. Snapshots still publish progress during a busy stream.
- Cloudflare Access Sign-in/expiry with the intended Session URL retained, an opaque
  random localStorage Sign-in id sent as `x-sign-in-id`, delayed waking feedback and
  a client/Brain version mismatch bar. No credentials or Session data go in storage.
- DOMPurify-sanitised markdown with lazily imported, limited-language Shiki highlighting.
  Images and executable/interactive HTML are not admitted from transcript content.
- Working copy Files, working and Session changes, file attachments, staged revert and a
  lazy Ghostty Sandbox terminal use the gateway's routed OpenCode APIs. Old Session snapshots
  may not survive a Reset. The terminal reconnects to the same Pty using its output cursor.
  Browser storage retains a random terminal owner and created Pty IDs for explicit recovery;
  disconnecting or closing a tab does not promise to stop the Sandbox shell. A matching owner
  marker in the Pty title also permits recovery when a creation response was lost.
- Client-only rendering (`ssr = false`) and `adapter-static`, producing `build/`
  with an `index.html` SPA fallback.
- Svelte compiler/type checks that fail on warnings.
- shadcn-svelte (Vega/neutral), Tailwind CSS 4 and locally hosted Geist, with
  global light/dark tokens in `src/routes/layout.css` and a generated Button.
- Vitest Browser Mode with headless Playwright Chromium; Button interaction tests
  exercise clicks, keyboard focus/activation and disabled state in a real browser.

The service worker pre-caches only the public shell and built assets, excluding
the Ghostty dynamic assets identified by the client build manifest. It never
writes runtime responses, API/auth/OAuth data or Session URLs to Cache Storage.
Returning offline can open the shell, not offline Session data. Push is ticket 45.
Use already-provisioned Project fixtures; Project lifecycle and provider/MCP login UI remain
later tickets. Browser fixtures do not establish live Sandbox or deployed WebSocket behavior.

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
mise exec -- pnpm exec vp test run --project pwa-shell
mise exec -- pnpm --filter @remote-opencode/pwa test:watch
```

The initial build emits shared contracts before consumers need them and is required
before the `pwa-shell` test, which opens the built app in Chromium and inspects real
service-worker Cache Storage. Component/service tests do not require a production
build. The dev
server provides live Svelte updates. The Worker instead serves the **built** PWA;
rebuild to update that shell. Integrated gateway/frontend HMR is not wired yet.

Install Chromium once after dependency installation (and again when Playwright
changes). Linux CI uses `playwright install --with-deps chromium` to install OS
libraries too. Root `pnpm run verify` includes the PWA browser and built-shell projects alongside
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
