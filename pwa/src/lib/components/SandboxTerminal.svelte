<script lang="ts">
import { onMount, untrack } from "svelte";
import type { Pty } from "@opencode/client/effect";
import type { SessionController } from "../session/controller.svelte.js";
import type { TerminalRenderer, TerminalSearchState } from "../session/terminal-renderer.js";
import { Button } from "./ui/button/index.js";
import { ChevronUp, ChevronDown } from "@lucide/svelte";

let {
  app,
  directory,
  existing,
  close,
  cleanupError = () => {},
  rendererLoader = () => import("../session/terminal-renderer.js"),
  class: className = "",
  compact = false,
}: {
  app: SessionController;
  directory: string;
  existing?: Pty.ID;
  close: () => void;
  cleanupError?: () => void;
  rendererLoader?: () => Promise<typeof import("../session/terminal-renderer.js")>;
  class?: string;
  compact?: boolean;
} = $props();

const id = $props.id();
let host: HTMLDivElement;
let terminal: TerminalRenderer | undefined;
let disposed = false;
let closing = $state(false);
let query = $state("");
let matchCount = $state(0);
let searching = $state(false);

const session = untrack(() =>
  app.terminal(
    directory,
    (text) => terminal?.write(text),
    () => {
      if (terminal) {
        session.resize(terminal.rows, terminal.cols);
        terminal.focus();
      }
    },
    existing,
  ),
);

function updateSearch(state: TerminalSearchState) {
  matchCount = state.count;
  searching = state.searching;
}

function registerHost(element: HTMLDivElement) {
  host = element;
}

function search(value: string) {
  query = value;
  terminal?.search(value);
}

function clearSearch() {
  query = "";
  matchCount = 0;
  searching = false;
  terminal?.clearSearch();
}

async function disconnectTerminal() {
  closing = true;

  try {
    await session.disconnect();
    close();
  } catch {
    cleanupError();
    closing = false;
  }
}

async function closeTerminal() {
  closing = true;

  if (await session.close()) close();
  else closing = false;
}

onMount(() => {
  const rendererAbort = new AbortController();

  void (async () => {
    try {
      const renderer = await rendererLoader();

      if (disposed) return;
      terminal = await renderer.createTerminalRenderer(host, {
        onData: (data) => session.input(data),
        onResize: (cols, rows) => session.resize(rows, cols),
        onSearchChange: updateSearch,
        signal: rendererAbort.signal,
      });

      if (disposed) {
        terminal.destroy();
        terminal = undefined;

        return;
      }

      await session.start();
    } catch {
      if (!disposed) session.initFailed();
    }
  })();

  return () => {
    disposed = true;
    rendererAbort.abort();
    terminal?.destroy();
    terminal = undefined;
    void session.disconnect().catch(cleanupError);
  };
});
</script>

<section
  aria-label="Sandbox terminal"
  class={[
    "terminal-shell flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden border bg-background lg:min-h-64",
    className,
    { compact },
  ]}
>
  <header class="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
    <div class="mr-auto flex min-w-0 items-center gap-2">
      <h2 class="truncate text-sm font-semibold">Sandbox terminal</h2>
      <span class="hidden text-xs text-muted-foreground sm:inline">
        Disconnecting keeps the shell running.
      </span>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        disabled={closing}
        onclick={() => {
          void disconnectTerminal();
        }}>Disconnect</Button
      >
      <Button
        variant="outline"
        disabled={closing}
        onclick={() => {
          void closeTerminal();
        }}>Close terminal</Button
      >
      {#if session.disconnected && session.hasTerminal}
        <Button
          variant="outline"
          disabled={closing}
          onclick={() => {
            void session.connect();
          }}>Reconnect</Button
        >
      {/if}
    </div>
  </header>

  <div class="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
    <label for={`${id}-terminal-find`} class="text-sm font-medium">Find</label>
    <input
      id={`${id}-terminal-find`}
      class="h-12 min-w-0 flex-1 rounded-md border bg-background px-3 font-mono text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:text-sm"
      type="search"
      maxlength={1024}
      placeholder="Search terminal output"
      bind:value={query}
      oninput={(event) => {
        search(event.currentTarget.value);
      }}
    />
    <span class="min-w-14 text-right text-xs tabular-nums text-muted-foreground" aria-live="polite">
      {searching ? "Searching…" : query ? `${matchCount} matches` : ""}
    </span>
    <Button
      variant="outline"
      disabled={!query || matchCount === 0}
      aria-label="Previous match"
      onclick={() => {
        terminal?.findPrevious();
      }}><ChevronUp /></Button
    >
    <Button
      variant="outline"
      disabled={!query || matchCount === 0}
      aria-label="Next match"
      onclick={() => {
        terminal?.findNext();
      }}><ChevronDown /></Button
    >
    <Button variant="outline" disabled={!query} onclick={clearSearch}>Clear</Button>
  </div>

  <p role="status" class="shrink-0 px-3 py-1.5 text-xs text-muted-foreground">{session.status}</p>
  <div
    {@attach registerHost}
    class="terminal-host min-h-0 min-w-0 flex-1 overflow-hidden"
    aria-label="Terminal input and output"
  ></div>
</section>

<style>
.terminal-shell {
  border-radius: 0.75rem;
}

.terminal-shell.compact {
  border-radius: 0.5rem;
}

.terminal-host {
  --term-bg: var(--terminal-background, var(--background));
  --term-fg: var(--terminal-foreground, var(--foreground));
  --term-cursor: var(--terminal-foreground, var(--primary));
  --term-font-family: var(--font-mono, monospace);
  --term-font-size: 14px;
  --term-row-height: 20px;
  --term-color-0: #18181b;
  --term-color-1: #b91c1c;
  --term-color-2: #15803d;
  --term-color-3: #a16207;
  --term-color-4: #1d4ed8;
  --term-color-5: #7e22ce;
  --term-color-6: #0e7490;
  --term-color-7: #e4e4e7;
  --term-color-8: #52525b;
  --term-color-9: #dc2626;
  --term-color-10: #16a34a;
  --term-color-11: #ca8a04;
  --term-color-12: #2563eb;
  --term-color-13: #9333ea;
  --term-color-14: #0891b2;
  --term-color-15: #fafafa;
  background: var(--term-bg);
  color: var(--term-fg);
}

:global(.dark) .terminal-host {
  --term-color-0: #09090b;
  --term-color-1: #f87171;
  --term-color-2: #4ade80;
  --term-color-3: #facc15;
  --term-color-4: #60a5fa;
  --term-color-5: #c084fc;
  --term-color-6: #22d3ee;
  --term-color-7: #d4d4d8;
  --term-color-8: #71717a;
  --term-color-9: #ef4444;
  --term-color-10: #22c55e;
  --term-color-11: #eab308;
  --term-color-12: #3b82f6;
  --term-color-13: #a855f7;
  --term-color-14: #06b6d4;
  --term-color-15: #fafafa;
}

@media (prefers-color-scheme: dark) {
  :global(html:not(.light)) .terminal-host {
    --term-color-0: #09090b;
    --term-color-1: #f87171;
    --term-color-2: #4ade80;
    --term-color-3: #facc15;
    --term-color-4: #60a5fa;
    --term-color-5: #c084fc;
    --term-color-6: #22d3ee;
    --term-color-7: #d4d4d8;
    --term-color-8: #71717a;
    --term-color-9: #ef4444;
    --term-color-10: #22c55e;
    --term-color-11: #eab308;
    --term-color-12: #3b82f6;
    --term-color-13: #a855f7;
    --term-color-14: #06b6d4;
    --term-color-15: #fafafa;
  }
}

@media (max-width: 640px) {
  .terminal-shell > header {
    padding-block: 0.5rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .terminal-shell * {
    scroll-behavior: auto;
  }
}
</style>
