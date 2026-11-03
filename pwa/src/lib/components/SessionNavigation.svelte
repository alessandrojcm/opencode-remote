<script lang="ts">
import { ChevronDown, FolderGit2, MessageSquareText, Plus } from "@lucide/svelte";
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";

let { app, close = () => {} }: { app: SessionController; close?: () => void } = $props();
const id = $props.id();

const projectLabel = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const projects = $derived(app.state.projects);
</script>

<div class="flex min-h-0 flex-1 flex-col gap-5">
  <section aria-label="Working copy" class="grid gap-2">
    <label for={`${id}-working-copy`} class="text-xs font-medium text-muted-foreground"
      >Working copy</label
    >
    <div class="relative">
      <FolderGit2
        class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <select
        id={`${id}-working-copy`}
        class="workspace-project-select min-h-11 w-full appearance-none rounded-lg border bg-background py-2 pr-9 pl-9 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        value={app.state.directory}
        disabled={app.state.pending || !projects.length}
        onchange={(event) => {
          void app.open({ directory: event.currentTarget.value });
          close();
        }}
      >
        <option value="" disabled>Choose a Project</option>
        {#each projects as project (project.id)}
          <option value={project.canonical}
            >{project.name ?? projectLabel(project.canonical)}</option
          >
        {/each}
      </select>
      <ChevronDown
        class="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
    </div>
    {#if app.state.directory}
      <p class="truncate px-1 text-xs text-muted-foreground" title={app.state.directory}>
        {app.state.directory}
      </p>
    {/if}
  </section>

  <div class="flex min-h-0 flex-1 flex-col gap-2">
    <div class="flex items-center justify-between gap-2 px-1">
      <h2 class="text-xs font-medium text-muted-foreground">Sessions</h2>
      <span class="text-xs tabular-nums text-muted-foreground">{app.state.sessions.length}</span>
    </div>

    {#if app.state.sessions.length}
      <nav aria-label="Sessions" class="min-h-0 flex-1 overflow-y-auto">
        <ul class="grid gap-1">
          {#each app.state.sessions as session (session.id)}
            {@const selected = session.id === app.state.session?.id}
            <li>
              <button
                type="button"
                aria-current={selected ? "page" : undefined}
                disabled={app.state.pending}
                class={[
                  "group flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                  { "bg-muted": selected },
                ]}
                onclick={() => {
                  void app.open({ directory: app.state.directory, sessionID: session.id });
                  close();
                }}
              >
                <MessageSquareText
                  class="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate font-medium"
                  >{session.title?.trim() || "Untitled Session"}</span
                >
                {#if session.time.updated}
                  <time
                    class="shrink-0 text-xs tabular-nums text-muted-foreground"
                    datetime={new Date(session.time.updated.epochMilliseconds).toISOString()}
                    title={new Date(session.time.updated.epochMilliseconds).toLocaleString()}
                    >{new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
                      new Date(session.time.updated.epochMilliseconds),
                    )}</time
                  >
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      </nav>
    {:else if app.state.directory}
      <p class="rounded-lg px-3 py-4 text-sm leading-relaxed text-muted-foreground">
        No Sessions yet. Start a new conversation when you’re ready.
      </p>
    {:else}
      <p class="rounded-lg px-3 py-4 text-sm leading-relaxed text-muted-foreground">
        Choose a provisioned Working copy to see its Sessions.
      </p>
    {/if}

    {#if !app.state.session && app.state.directory}
      <Button
        variant="outline"
        class="w-full justify-start gap-2"
        disabled={app.state.pending || app.state.connection !== "live"}
        onclick={() => {
          void app.create();
          close();
        }}
      >
        <Plus class="size-4" aria-hidden="true" />
        New Session
      </Button>
    {/if}
  </div>
</div>
