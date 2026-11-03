<script lang="ts">
import type { FileSystem } from "@opencode/client/effect";
import type { SessionDiffOutput } from "@opencode/client/effect/api";
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";
import * as Tabs from "./ui/tabs/index.js";
import CodeBlock from "./CodeBlock.svelte";
import DiffPatch from "./DiffPatch.svelte";
import { languageForPath } from "./transcript-tools.js";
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
let expanded = $state<Record<string, boolean>>({});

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

function choose(next: string) {
  if (next !== "files" && next !== "changes" && next !== "session") return;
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

<section aria-label="Session tools" class="min-w-0 space-y-3 rounded-xl border p-4">
  <Tabs.Root value={tab} onValueChange={choose}>
    <div class="flex flex-wrap items-center gap-2">
      <Tabs.List aria-label="Session tools views">
        <Tabs.Trigger value="files">Files</Tabs.Trigger>
        <Tabs.Trigger value="changes">Changes</Tabs.Trigger>
        <Tabs.Trigger value="session">Session changes</Tabs.Trigger>
      </Tabs.List>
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
      <Tabs.Content value="files">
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
                class="min-h-12 break-all text-left underline"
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
          <CodeBlock {app} code={content} language={languageForPath(selected)} />{/if}
      </Tabs.Content>
    {:else}
      <Tabs.Content value={tab}>
        {#each diffs as diff (diff.file)}
          <details
            ontoggle={(event) => {
              expanded[diff.file] = event.currentTarget.open;
            }}
          >
            <summary class="min-h-12 cursor-pointer break-all py-3"
              >{diff.file} · {diff.status} · +{diff.additions} −{diff.deletions}</summary
            >
            {#if expanded[diff.file]}<DiffPatch
                patch={diff.patch}
                label={`Diff for ${diff.file}`}
              />{/if}
          </details>
        {:else}{#if !loading && !error}<p class="text-sm text-muted-foreground">
              No changes to show.{#if tab === "session"}
                Older Session snapshots may be unavailable after a Reset.{/if}
            </p>{/if}{/each}
      </Tabs.Content>
    {/if}
  </Tabs.Root>
</section>
