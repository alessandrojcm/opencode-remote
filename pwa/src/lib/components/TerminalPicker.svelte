<script lang="ts">
import { onMount } from "svelte";
import type { Pty } from "@opencode/client/effect";
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";

let {
  app,
  directory,
  open,
  disabled,
}: { app: SessionController; directory: string; open: (id?: Pty.ID) => void; disabled: boolean } =
  $props();

let ptys = $state.raw<readonly Pty.Info[]>([]);
let error = $state("");
let loading = $state(true);

async function refresh() {
  loading = true;

  try {
    ptys = await app.terminals(directory);
    error = "";
  } catch {
    error = "Could not list saved terminals. Try again.";
  } finally {
    loading = false;
  }
}

async function remove(id: Pty.ID) {
  try {
    await app.removeTerminal(directory, id);
    await refresh();
  } catch {
    error = "Could not close this terminal. Try again.";
  }
}

onMount(() => {
  void refresh();
});
</script>

<section aria-label="Saved Sandbox terminals" class="min-w-0 space-y-4">
  <div class="flex flex-wrap items-center gap-3">
    <p class="mr-auto max-w-prose text-sm text-muted-foreground">
      Shells can keep running after you leave. This list includes terminals created by this browser.
    </p>
    <Button variant="outline" {disabled} onclick={() => open()}>Open Sandbox terminal</Button>
    <Button
      variant="outline"
      onclick={() => {
        void refresh();
      }}>Refresh</Button
    >
  </div>
  {#if error}<p role="alert" class="text-sm text-destructive">{error}</p>{/if}
  {#if loading}
    <p
      role="status"
      class="rounded-lg border border-dashed px-4 py-5 text-sm text-muted-foreground"
    >
      Loading saved terminals…
    </p>
  {:else if ptys.length === 0}
    <p class="rounded-lg border border-dashed px-4 py-5 text-sm text-muted-foreground">
      No saved terminals for this browser.
    </p>
  {:else}
    <ul class="divide-y rounded-lg border">
      {#each ptys as pty (pty.id)}
        <li class="flex min-w-0 flex-wrap items-center gap-3 p-3">
          <div class="mr-auto min-w-0">
            <p class="truncate text-sm font-medium">{pty.title}</p>
            <p class="mt-1 flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground">
              <span>{pty.status}</span>
              <code class="max-w-full truncate font-mono">{pty.id}</code>
            </p>
          </div>
          <Button
            variant="outline"
            disabled={disabled || pty.status === "exited"}
            onclick={() => open(pty.id)}>Resume</Button
          >
          <Button
            variant="outline"
            onclick={() => {
              void remove(pty.id);
            }}>Close saved terminal</Button
          >
        </li>
      {/each}
    </ul>
  {/if}
</section>
