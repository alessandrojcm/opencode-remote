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

async function refresh() {
  try {
    ptys = await app.terminals(directory);
    error = "";
  } catch {
    error = "Could not list saved terminals. Try again.";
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
<section aria-label="Saved Sandbox terminals" class="space-y-3 rounded-lg border p-3">
  <p class="text-sm">
    Terminals can continue running when you leave. Only terminals created by this browser are
    listed.
  </p>
  {#if error}<p role="alert">{error}</p>{/if}
  <div class="flex gap-2">
    <Button variant="outline" {disabled} onclick={() => open()}>Open Sandbox terminal</Button
    ><Button
      variant="outline"
      onclick={() => {
        void refresh();
      }}>Refresh terminals</Button
    >
  </div>
  <ul class="space-y-2">
    {#each ptys as pty (pty.id)}<li class="flex flex-wrap items-center gap-2">
        <span class="text-sm">{pty.title} · {pty.status} · {pty.id}</span><Button
          variant="outline"
          disabled={disabled || pty.status === "exited"}
          onclick={() => open(pty.id)}>Resume</Button
        ><Button
          variant="outline"
          onclick={() => {
            void remove(pty.id);
          }}>Close saved terminal</Button
        >
      </li>{/each}
  </ul>
</section>
