<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import { onDestroy } from "svelte";
import MarkdownText from "./MarkdownText.svelte";
import { Button } from "./ui/button/index.js";
import { codeFence } from "./transcript-tools.js";

let {
  app,
  code,
  language = "text",
}: { app: SessionController; code: string; language?: string } = $props();

let copied = $state(false);
let copyFailed = $state(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const markdown = $derived(codeFence(code, language));

async function copyCode() {
  try {
    await navigator.clipboard.writeText(code);
    copied = true;
    copyFailed = false;

    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied = false;
      copyTimer = undefined;
    }, 1800);
  } catch {
    copied = false;
    copyFailed = true;
  }
}

onDestroy(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

<div class="group/code relative min-w-0 max-w-full">
  <div class="min-w-0 max-w-full overflow-x-auto">
    <MarkdownText {app} text={markdown} />
  </div>
  <Button
    variant="outline"
    size="sm"
    class="absolute right-2 top-2 min-h-11 min-w-11 opacity-100 sm:opacity-0 sm:group-hover/code:opacity-100 sm:focus-within:opacity-100"
    aria-label={copied ? "Code copied" : "Copy code"}
    onclick={() => {
      void copyCode();
    }}
  >
    {copied ? "Copied" : "Copy"}
  </Button>
  {#if copyFailed}
    <p role="status" class="sr-only">Clipboard access is unavailable.</p>
  {/if}
</div>
