<script lang="ts">
import type { FileSystem } from "@opencode/client/effect";
import type { SessionDiffOutput } from "@opencode/client/effect/api";
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";
import { onMount } from "svelte";

let {
  app,
  directory,
  sessionID,
}: {
  app: SessionController;
  directory: string;
  sessionID: NonNullable<SessionController["state"]["session"]>["id"];
} = $props();

let tab = $state<"files" | "changes" | "session">("files");
let path = $state(".");
let entries = $state.raw<readonly FileSystem.Entry[]>([]);
let selected = $state("");
let content = $state("");
let diffs = $state.raw<SessionDiffOutput>([]);
let loading = $state(false);
let error = $state("");
let generation = 0;

async function load(next = path) {
  const current = ++generation;
  loading = true;
  error = "";

  try {
    if (tab === "files") {
      const result = await app.files(directory, next);

      if (current !== generation) return;
      path = next;
      entries = result;
      selected = "";
    } else {
      const result =
        tab === "changes" ? await app.changes(directory) : await app.diff(directory, sessionID);

      if (current !== generation) return;
      diffs = result;
    }
  } catch {
    if (current === generation)
      error =
        tab === "session"
          ? "Session changes could not be loaded. Older snapshots may be unavailable after a Reset."
          : "Could not load this view. Try again.";
  } finally {
    if (current === generation) loading = false;
  }
}

async function openFile(file: string) {
  const current = ++generation;
  loading = true;
  error = "";

  try {
    const result = await app.readFile(directory, file);

    if (current === generation) {
      selected = file;
      content = result;
    }
  } catch {
    if (current === generation) error = "Could not read this file. Try again.";
  } finally {
    if (current === generation) loading = false;
  }
}

function choose(next: typeof tab) {
  tab = next;
  void load();
}

onMount(() => {
  void load();

  return () => {
    generation++;
  };
});
</script>

<section aria-label="Session tools" class="space-y-3 rounded-xl border p-4">
  <div class="flex flex-wrap gap-2">
    <Button variant={tab === "files" ? "default" : "outline"} onclick={() => choose("files")}
      >Files</Button
    >
    <Button variant={tab === "changes" ? "default" : "outline"} onclick={() => choose("changes")}
      >Changes</Button
    >
    <Button variant={tab === "session" ? "default" : "outline"} onclick={() => choose("session")}
      >Session changes</Button
    >
    <Button
      variant="outline"
      onclick={() => {
        void load();
      }}>Refresh</Button
    >
  </div>
  {#if loading}<p role="status">Loading…</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if tab === "files"}
    <p class="break-all text-sm">{path === "." ? "Working copy" : path}</p>
    {#if path !== "."}<Button
        variant="outline"
        onclick={() => {
          void load(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");
        }}>Up</Button
      >{/if}
    <ul class="space-y-2">
      {#each entries as entry (entry.path)}
        <li>
          <button
            class="break-all text-left underline"
            onclick={() => {
              if (entry.type === "directory") void load(entry.path.replace(/\/$/, ""));
              else void openFile(entry.path);
            }}
            >{entry.path}{entry.type === "directory" && !entry.path.endsWith("/")
              ? "/"
              : ""}</button
          >
        </li>
      {:else}
        {#if !loading && !error}<li class="text-sm text-muted-foreground">
            This directory is empty.
          </li>{/if}
      {/each}
    </ul>
    {#if selected}<h3 class="break-all font-semibold">{selected}</h3>
      <pre
        class="max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm">{content}</pre>{/if}
  {:else}
    {#each diffs as diff (diff.file)}
      <details>
        <summary class="break-all"
          >{diff.file} · {diff.status} · +{diff.additions} −{diff.deletions}</summary
        >
        <pre class="overflow-auto text-sm">{diff.patch}</pre>
      </details>
    {:else}{#if !loading && !error}<p class="text-sm text-muted-foreground">
          No changes to show.{#if tab === "session"}
            Older Session snapshots may be unavailable after a Reset.{/if}
        </p>{/if}{/each}
  {/if}
</section>
