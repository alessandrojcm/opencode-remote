<script lang="ts">
import { onMount, untrack } from "svelte";
import type { Terminal } from "ghostty-web";
import type { Pty } from "@opencode/client/effect";
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";

let {
  app,
  directory,
  existing,
  close,
  cleanupError = () => {},
  loader = () => import("ghostty-web"),
}: {
  app: SessionController;
  directory: string;
  existing?: Pty.ID;
  close: () => void;
  cleanupError?: () => void;
  loader?: () => Promise<typeof import("ghostty-web")>;
} = $props();

let host: HTMLDivElement;
let terminal: Terminal | undefined;
let disposed = false;
let closing = $state(false);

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

async function closeTerminal() {
  closing = true;

  if (await session.close()) close();
  closing = false;
}

onMount(() => {
  void (async () => {
    try {
      const ghostty = await loader();
      await ghostty.init();

      if (disposed) return;
      terminal = new ghostty.Terminal({ fontSize: 14, cursorBlink: true });
      const fit = new ghostty.FitAddon();
      terminal.open(host);
      terminal.loadAddon(fit);
      fit.fit();
      fit.observeResize();
      terminal.onData((data) => session.input(data));
      terminal.onResize(({ rows, cols }) => session.resize(rows, cols));
      await session.start();
    } catch {
      if (!disposed) session.initFailed();
    }
  })();

  return () => {
    disposed = true;
    terminal?.dispose();
    void session.disconnect().catch(cleanupError);
  };
});
</script>

<section aria-label="Sandbox terminal" class="space-y-3 rounded-xl border p-4">
  <div class="flex flex-wrap items-center gap-2">
    <h2 class="font-semibold">Sandbox terminal</h2>
    <p class="text-sm">Disconnecting or leaving the page does not stop the shell.</p>
    <Button
      variant="outline"
      disabled={closing}
      onclick={() => {
        void session.disconnect().then(close);
      }}>Disconnect</Button
    >
    <Button
      variant="outline"
      disabled={closing}
      onclick={() => {
        void closeTerminal();
      }}>Close terminal</Button
    >
    {#if session.disconnected && session.hasTerminal}<Button
        variant="outline"
        onclick={() => {
          void session.connect();
        }}>Reconnect</Button
      >{/if}
  </div>
  <p role="status" class="text-sm">{session.status}</p>
  <div
    bind:this={host}
    class="h-64 min-w-0 overflow-hidden bg-black"
    aria-label="Terminal input and output"
  ></div>
</section>
