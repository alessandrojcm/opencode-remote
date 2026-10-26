<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";

let { app }: { app: SessionController } = $props();
let draft = $state("");
const disabled = $derived(app.state.pending || app.state.connection !== "live");

async function send(event: SubmitEvent) {
  event.preventDefault();
  const text = draft.trim();

  if (text && (await app.send(text))) draft = "";
}
</script>

<form
  onsubmit={send}
  class="sticky bottom-0 space-y-3 rounded-xl border bg-background p-4 shadow-sm"
  style="padding-bottom: max(1rem, env(safe-area-inset-bottom))"
>
  <label for="message" class="text-sm font-semibold">Message</label>
  <textarea
    id="message"
    bind:value={draft}
    rows="3"
    class="control resize-y"
    {disabled}
    placeholder="What should the agent work on?"></textarea>
  <div class="flex items-center justify-between gap-3">
    <p class="text-xs text-muted-foreground">Work continues when you leave.</p>
    <div class="flex gap-2">
      {#if app.state.running}<Button
          variant="outline"
          onclick={() => {
            void app.interrupt();
          }}
          {disabled}>Interrupt</Button
        >{/if}
      <Button type="submit" disabled={disabled || !draft.trim()}
        >{app.state.pending ? "Sending…" : "Send"}</Button
      >
    </div>
  </div>
</form>
