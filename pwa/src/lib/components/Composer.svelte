<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";
import type { FileSystem } from "@opencode/client/effect";

let { app }: { app: SessionController } = $props();
let draft = $state("");
let query = $state("");
let picking = $state(false);
let candidates = $state.raw<readonly FileSystem.Entry[]>([]);
let paths = $state<string[]>([]);
let pickerError = $state("");
let approvedRevision = $state<number>();
const disabled = $derived(app.state.pending || app.state.connection !== "live");

const confirmSend = $derived(
  app.state.session?.revert !== undefined && approvedRevision === app.revertRevision,
);

async function send(event: SubmitEvent) {
  event.preventDefault();
  const text = draft.trim();

  if (app.state.session?.revert && !confirmSend) {
    approvedRevision = app.revertRevision;

    return;
  }

  approvedRevision = undefined;

  if (text && (await app.send(text, paths))) {
    draft = "";
    paths = [];
  }
}

async function searchFiles() {
  pickerError = "";

  try {
    candidates = await app.findFiles(app.state.directory, query);
  } catch {
    pickerError = "Could not find files. Try again.";
  }
}
</script>

<form
  onsubmit={send}
  class="sticky bottom-0 space-y-3 rounded-xl border bg-background p-4 shadow-sm"
  style="padding-bottom: max(1rem, env(safe-area-inset-bottom))"
>
  <label for="message" class="text-sm font-semibold">Message</label>
  {#if app.state.session?.revert}<p class="text-sm">
      Sending commits the staged rewind and permanently removes later messages.
    </p>{/if}
  {#if confirmSend && app.state.session?.revert}<div class="rounded-lg border p-3">
      <p>Confirm sending and permanently removing later messages?</p>
      <Button
        type="button"
        variant="outline"
        onclick={() => {
          approvedRevision = undefined;
        }}>Cancel</Button
      >
    </div>{/if}
  <textarea
    id="message"
    bind:value={draft}
    rows="3"
    class="control resize-y"
    {disabled}
    placeholder="What should the agent work on?"></textarea>
  {#if paths.length}<ul aria-label="Selected files" class="space-y-1">
      {#each paths as path (path)}<li class="break-all text-sm">
          @{path}
          <button
            type="button"
            class="underline"
            aria-label={`Remove ${path}`}
            onclick={() => {
              paths = paths.filter((item) => item !== path);
            }}>Remove</button
          >
        </li>{/each}
    </ul>{/if}
  {#if picking}
    <div class="space-y-2 rounded-lg border p-3">
      <label for="file-search" class="text-sm font-semibold">Find a file</label>
      <div class="flex gap-2">
        <input id="file-search" class="control" bind:value={query} /><Button
          type="button"
          variant="outline"
          onclick={() => {
            void searchFiles();
          }}>Search</Button
        >
      </div>
      {#if pickerError}<p role="alert">{pickerError}</p>{/if}
      <ul class="max-h-48 space-y-2 overflow-auto">
        {#each candidates as file (file.path)}<li>
            <button
              type="button"
              class="break-all text-left underline"
              onclick={() => {
                if (!paths.includes(file.path)) paths = [...paths, file.path];
                picking = false;
              }}>@{file.path}</button
            >
          </li>{/each}
      </ul>
    </div>
  {/if}
  <div class="flex items-center justify-between gap-3">
    <Button
      type="button"
      variant="outline"
      {disabled}
      onclick={() => {
        picking = !picking;
        if (picking) void searchFiles();
      }}>@file</Button
    >
    <div class="flex gap-2">
      {#if app.state.running}<Button
          variant="outline"
          onclick={() => {
            void app.interrupt();
          }}
          {disabled}>Interrupt</Button
        >{/if}
      <Button type="submit" disabled={disabled || !draft.trim()}
        >{app.state.pending
          ? "Sending…"
          : confirmSend && app.state.session?.revert
            ? "Confirm send"
            : "Send"}</Button
      >
    </div>
  </div>
</form>
