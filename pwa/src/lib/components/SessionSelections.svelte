<script lang="ts">
import { Check, ChevronDown, Cpu, Search } from "@lucide/svelte";
import type { Agent } from "@opencode/client/effect";
import type { SessionController } from "../session/controller.svelte.js";
import { modelKey, modelOptions } from "../session/models.js";
import { Button } from "./ui/button/index.js";
import * as Dialog from "./ui/dialog/index.js";

let { app }: { app: SessionController } = $props();
let modelOpen = $state(false);
let modelQuery = $state("");

const disabled = $derived(app.state.pending || app.state.connection !== "live");

const agents = $derived(
  app.state.agents.filter((agent) => !agent.hidden && agent.mode !== "subagent"),
);

const choices = $derived(modelOptions(app.state.models));

const selectedModel = $derived(
  choices.find((choice) => choice.key === modelKey(app.state.session?.model)),
);

const selectedAgent = $derived(agents.find((agent) => agent.id === app.state.session?.agent));

const filteredChoices = $derived.by(() => {
  const query = modelQuery.trim().toLocaleLowerCase();

  if (!query) return choices.slice(0, 40);

  return choices
    .filter((choice) => `${choice.label} ${choice.key}`.toLocaleLowerCase().includes(query))
    .slice(0, 100);
});

function openModels() {
  modelQuery = "";
  modelOpen = true;
}

function chooseModel(key: string) {
  void app.selectModel(key);
  modelOpen = false;
}

function chooseAgent(event: Event) {
  if (!(event.currentTarget instanceof HTMLSelectElement)) return;

  const id = event.currentTarget.value;

  if (id) void app.selectAgent(id);
}

function agentName(agent: Agent.Info | undefined) {
  return agent?.name ?? "Default agent";
}
</script>

<div class="flex min-w-0 flex-wrap items-center gap-2">
  <label class="sr-only" for="session-agent">Agent</label>
  <div class="relative min-w-0">
    <select
      id="session-agent"
      class="session-selection-select min-h-11 max-w-28 appearance-none rounded-lg border-0 bg-transparent py-2 pr-8 pl-2 text-base font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:text-sm"
      value={app.state.session?.agent ?? ""}
      {disabled}
      onchange={chooseAgent}
      aria-label="Agent"
      title={`Agent: ${agentName(selectedAgent)}`}
    >
      <option value="" disabled>Agent</option>
      {#each agents as agent (agent.id)}
        <option value={agent.id}>{agent.name}</option>
      {/each}
    </select>
    <ChevronDown
      class="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground"
      aria-hidden="true"
    />
  </div>

  <Dialog.Root bind:open={modelOpen}>
    <Dialog.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost"
          class="min-w-0 max-w-32 justify-between gap-2 px-2 sm:max-w-48"
          {disabled}
          aria-label="Model"
          aria-haspopup="dialog"
          onclick={openModels}
        >
          <span class="flex min-w-0 items-center gap-2">
            <Cpu data-icon="inline-start" aria-hidden="true" />
            <span class="truncate">{selectedModel?.label ?? "Model"}</span>
          </span>
          <ChevronDown data-icon="inline-end" aria-hidden="true" />
        </Button>
      {/snippet}
    </Dialog.Trigger>
    <Dialog.Content class="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-xl">
      <Dialog.Header>
        <Dialog.Title>Choose a model</Dialog.Title>
        <Dialog.Description>Search by model, provider, or reasoning variant.</Dialog.Description>
      </Dialog.Header>
      <div class="p-4">
        <label class="relative block">
          <span class="sr-only">Search models</span>
          <Search
            class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            class="min-h-12 w-full rounded-lg border bg-background py-2 pr-3 pl-9 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
            type="search"
            bind:value={modelQuery}
            placeholder="Search models or providers"
          />
        </label>
      </div>
      <div class="min-h-0 max-h-[min(60dvh,28rem)] overflow-y-auto px-2 pb-3">
        <ul aria-label="Available models" class="grid gap-1">
          {#if filteredChoices.length}
            {#each filteredChoices as choice (choice.key)}
              {@const selected = choice.key === modelKey(app.state.session?.model)}
              <li>
                <button
                  type="button"
                  class="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  aria-pressed={selected}
                  onclick={() => chooseModel(choice.key)}
                >
                  <span class="min-w-0 truncate">{choice.label}</span>
                  {#if selected}<Check
                      class="size-4 shrink-0 text-primary"
                      aria-hidden="true"
                    />{/if}
                </button>
              </li>
            {/each}
            {#if filteredChoices.length === 100 || (!modelQuery.trim() && choices.length > 40)}
              <li class="px-3 py-2 text-xs text-muted-foreground">
                Refine your search to see more models and specific variants.
              </li>
            {/if}
          {:else}
            <li class="px-3 py-8 text-center text-sm text-muted-foreground">
              No models match “{modelQuery}”.
            </li>
          {/if}
        </ul>
      </div>
    </Dialog.Content>
  </Dialog.Root>
</div>
