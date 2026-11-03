# PWA

`@remote-opencode/pwa` is the browser application: a Svelte 5/SvelteKit static
SPA served by the [gateway Worker](../worker/README.md). It has no SvelteKit
application server.

## Current implementation

- A signed-in, phone-first Session workspace on the pinned OpenCode V2 client: transcript,
  composer, interrupt, Session creation, permissions/questions and model/agent/variant selection.
- Catalog slash commands use `session.command`, not literal prompts; `/new` and `/compact`
  are local actions. Skills and agent mentions are structured prompt context. Inline `@file`
  search is caret-aware, debounced and ignores stale responses; the explicit file picker remains.
  Bare `@` lists root files, searched files retain the Brain's fuzzy ranking, and the menu shows
  pending, empty and failed search states without discarding the draft.
- Local images and text files are inline attachments, bounded with the complete serialized request
  to the gateway's 1 MiB limit. Drafts survive failed requests; no private draft is persisted.
- shadcn-svelte AI Elements compose message bubbles, expandable thinking/tool traces and chat
  scroll behavior. Known tool input/output, errors, skill invocations and shell results have
  readable displays. Messages and code can be copied. Turn anchors and Jump to latest follow
  streaming without moving a reader who has scrolled into history.
- The composer stays inside the visual viewport above a software keyboard. Sessions and
  Files/Changes live in dismissible sheets; the Sandbox terminal is an explicitly opened panel.
  On phones the open terminal uses the active workspace instead of sharing a cramped split
  with chat; the conversation returns when the panel is hidden. Larger screens retain the dock.
  Desktop Enter sends, Shift+Enter adds a line; phone Enter adds a line. IME Enter never sends.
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
  lazy wterm DOM terminal with its Ghostty core use the gateway's routed OpenCode APIs. Old Session snapshots
  may not survive a Reset. The terminal reconnects to the same Pty using its output cursor.
  Browser storage retains a random terminal owner and created Pty IDs for explicit recovery;
  disconnecting or closing a tab does not promise to stop the Sandbox shell. A matching owner
  marker in the Pty title also permits recovery when a creation response was lost.
  Changes use lazy vanilla `@pierre/diffs` with a unified phone layout, light/dark syntax themes,
  line numbers and plaintext fallback for unsupported patches; files use the existing Shiki renderer.
- Client-only rendering (`ssr = false`) and `adapter-static`, producing `build/`
  with an `index.html` SPA fallback.
- Svelte compiler/type checks that fail on warnings.
- shadcn-svelte (Vega/neutral), Tailwind CSS 4 and locally hosted Geist, with
  global light/dark tokens in `src/routes/layout.css`, Geist Mono for code/terminal output,
  and generated accessible UI primitives. Desktop Session navigation stays visible; the
  phone keeps navigation in a sheet and context actions in the composer's menu. Model/variant
  selection is searchable and keeps the unsent draft intact.
- Vitest Browser Mode with headless Playwright Chromium; Button interaction tests
  exercise clicks, keyboard focus/activation and disabled state in a real browser.

The service worker pre-caches only the public shell and built assets, excluding
the optional terminal/diff/highlighter dependency graphs identified by the client build manifest
(while retaining chunks shared with initial routes). It never
writes runtime responses, API/auth/OAuth data or Session URLs to Cache Storage.
Returning offline can open the shell, not offline Session data. Push is ticket 45.
Use already-provisioned Project fixtures; Project lifecycle and provider/MCP login UI remain
later tickets. Browser fixtures do not establish live Sandbox or deployed WebSocket behavior.

Chat parity here is against the pinned OpenCode protocol and upstream composer/timeline behavior,
not every desktop-web feature. Project lifecycle, provider/MCP setup, reference mentions, prompt
history, message branching and specialized todo/subagent dashboards are not added in this slice.
Physical-phone keyboard, Access sign-in and deployed Brain acceptance still belong to ticket 49;
Chromium viewport/resizing tests are local browser evidence, not phone-device evidence.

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
mise exec -- pnpm run dev
mise exec -- pnpm run dev:frontend
mise exec -- pnpm run build
mise exec -- pnpm --filter @remote-opencode/pwa typecheck
mise exec -- pnpm --filter @remote-opencode/pwa typecheck:watch
mise exec -- pnpm --filter @remote-opencode/pwa test:install
mise exec -- pnpm --filter @remote-opencode/pwa test
mise exec -- pnpm exec vp test run --project pwa-shell
mise exec -- pnpm --filter @remote-opencode/pwa test:watch
```

The root `pnpm dev` builds the Worker and workspace dependencies, runs the
compiled gateway Worker in local workerd with in-memory credentials, and starts
the PWA on port 5173. API/auth/OAuth and `/cdn-cgi` traffic goes through the real gateway
authentication and Project-scope policy; PWA components still hot-update. See
the root [local development instructions](../README.md#local-development) for
the default existing dogfood Brain, explicit local Brain configuration, and
credential handling. Port 5173 is strict: an already-running server is not
stopped or replaced.

`pnpm dev:frontend` starts only the Svelte app for UI work and has no local
gateway proxy/backend. The Worker serving the **built** PWA is a separate
workflow; rebuild the PWA to update its static shell. The initial build emits
shared contracts before consumers need them and is required before the
`pwa-shell` test, which opens the built app in Chromium and inspects real
service-worker Cache Storage. Component/service tests do not require a
production build.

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
dark tokens; Appearance defaults to the system preference and stores only the public light/dark
choice in localStorage.

## Terminal renderer

`session/terminal-renderer.ts` adapts vanilla `@wterm/dom` with `@wterm/ghostty`.
It does not use wterm's WebSocket transport: `TerminalSessions` still owns OpenCode's Pty
tickets, output cursor framing, reconnection and explicit close/removal. Reconnection never
replays user input. The DOM renderer provides native text selection, accessible keyboard/touch
input and bounded Find across retained output.

WTerm does not dispose a caller-supplied core. Cleanup destroys the DOM instance **and** disposes
Ghostty, including cancellation during initialization. Ghostty scrollback is a **byte budget**
(2 MiB here), not a line count. Kitty images and WebMCP are disabled; application clipboard
requests, titles and working-directory reports do not trigger host actions.

Theme updates read `--terminal-background` / `--terminal-foreground`, not WTerm's `--term-*`
inline colors, and update the live core without resetting its history. Code highlighting also
ships both light and dark token colors so appearance changes do not require a new render.
