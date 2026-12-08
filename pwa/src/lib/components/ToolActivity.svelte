<script lang="ts">
import { Wrench } from "@lucide/svelte";
import { onMount } from "svelte";
import type { SessionController } from "../session/controller.svelte.js";
import CodeBlock from "./CodeBlock.svelte";
import DiffPatch from "./DiffPatch.svelte";
import MarkdownText from "./MarkdownText.svelte";
import { Button } from "./ui/button/index.js";
import { Badge } from "./ui/badge/index.js";
import * as Alert from "./ui/alert/index.js";
import * as Trace from "./ui/trace/index.js";
import {
  toolFileDiffs,
  toolInputEntries,
  toolStatusLabel,
  toolSummary,
  toolTitle,
  type AssistantTool,
} from "./transcript-tools.js";

let { app, tool }: { app: SessionController; tool: AssistantTool } = $props();
let open = $state(false);
let expandedOutputs = $state(new Set<number>());

onMount(() => {
  open = tool.state.status !== "completed";
});

const inputEntries = $derived(toolInputEntries(tool));
const changedFiles = $derived(toolFileDiffs(tool));
const summary = $derived(toolSummary(tool, inputEntries));

interface ToolOutputFile {
  name?: string;
  mime: string;
  uri: string;
}

function outputContent(current: AssistantTool) {
  switch (current.state.status) {
    case "completed":
      return current.state.content;
    case "error":
      return current.state.content ?? [];
    case "streaming":
    case "running":
      return [];
  }
}

function outputTextFor(current: AssistantTool): string[] {
  return outputContent(current).flatMap((item) => (item.type === "text" ? [item.text] : []));
}

function filesFor(current: AssistantTool): ToolOutputFile[] {
  return outputContent(current).flatMap((item) =>
    item.type === "file" ? [{ name: item.name, mime: item.mime, uri: item.uri }] : [],
  );
}

const outputText = $derived(outputTextFor(tool));
const fileOutputs = $derived(filesFor(tool));

function isCommandTool(name: string): boolean {
  return name === "bash" || name === "shell";
}

function isPatch(text: string): boolean {
  return text.startsWith("diff --git ") || (text.startsWith("--- ") && text.includes("\n+++ "));
}

function safeFilename(name: string | undefined, uri: string): string {
  if (name) return name;
  const basename = uri.split(/[\\/]/).pop() || uri;

  try {
    return decodeURIComponent(basename);
  } catch {
    return basename;
  }
}

function inputText(current: AssistantTool): string {
  if (current.state.status === "streaming") return current.state.input;

  return JSON.stringify(current.state.input, null, 2) ?? String(current.state.input);
}

function toggleOutput(index: number) {
  const next = new Set(expandedOutputs);

  if (next.has(index)) next.delete(index);
  else next.add(index);

  expandedOutputs = next;
}
</script>

<Trace.Root>
  <Trace.Collapsible bind:open>
    <Trace.CollapsibleTrigger
      aria-label={`${open ? "Collapse" : "Expand"} ${toolTitle(tool.name)} tool activity`}
    >
      <Trace.Line
        status={tool.state.status === "error"
          ? "error"
          : tool.state.status === "streaming"
            ? "pending"
            : tool.state.status === "running"
              ? "running"
              : undefined}
      >
        <Trace.Icon><Wrench /></Trace.Icon>
        <Trace.Title>{toolTitle(tool.name)}</Trace.Title>
        <Trace.Description class="max-w-[min(55vw,24rem)] truncate">{summary}</Trace.Description>
        <Badge
          variant={tool.state.status === "error"
            ? "destructive"
            : tool.state.status === "completed"
              ? "outline"
              : "secondary"}
          class="shrink-0"
        >
          {tool.state.status === "streaming" ? "Waiting" : toolStatusLabel(tool.state.status)}
        </Badge>
      </Trace.Line>
    </Trace.CollapsibleTrigger>
    <Trace.CollapsibleContent>
      {#if tool.state.status === "streaming"}
        <p class="text-sm text-muted-foreground">Waiting for tool input…</p>
      {/if}
      {#if inputEntries.length > 0}
        <dl class="mb-3 flex min-w-0 flex-col gap-2 text-sm">
          {#each inputEntries as entry (entry.label)}
            <div class="min-w-0">
              <dt class="font-medium text-foreground">{entry.label}</dt>
              {#if isCommandTool(tool.name) && entry.label === "command"}
                <dd class="min-w-0"><CodeBlock {app} code={entry.value} language="bash" /></dd>
              {:else}
                <dd class="break-words text-muted-foreground">{entry.value}</dd>
              {/if}
            </div>
          {/each}
        </dl>
      {/if}
      {#if tool.state.status !== "streaming" && Object.keys(tool.state.input).length > 0}
        <details class="mb-3 rounded-md border px-3 py-2 text-sm">
          <summary class="min-h-9 cursor-pointer py-2 font-medium">Full tool input</summary>
          <div class="mt-2"><CodeBlock {app} code={inputText(tool)} language="json" /></div>
        </details>
      {/if}
      {#if tool.state.status === "error"}
        <Alert.Root variant="destructive" class="mb-3">
          <Alert.Title>Tool failed · {tool.state.error.type}</Alert.Title>
          <Alert.Description class="space-y-1">
            <p class="break-words text-foreground">{tool.state.error.message}</p>
            <p>The tool was not retried automatically.</p>
          </Alert.Description>
        </Alert.Root>
      {/if}
      {#each changedFiles as file (file.file)}
        <div class="mb-3 min-w-0">
          <p class="mb-2 break-all text-sm font-medium">{file.file}</p>
          <DiffPatch patch={file.patch} label={`Diff for ${file.file}`} />
        </div>
      {/each}
      {#each outputText as text, index (`${tool.id}:output:${index}`)}
        {@const isLong = text.length > 12000}
        {@const expanded = expandedOutputs.has(index)}
        {@const displayed = isLong && !expanded ? text.slice(0, 12000) : text}
        {#if isPatch(text) && (!isLong || expanded)}
          <DiffPatch patch={text} />
        {:else if isCommandTool(tool.name)}
          <CodeBlock {app} code={displayed} language={isPatch(text) ? "diff" : "text"} />
        {:else}
          <MarkdownText {app} text={displayed} />
        {/if}
        {#if isLong}
          <Button
            variant="ghost"
            class="min-h-11"
            aria-expanded={expanded}
            onclick={() => {
              toggleOutput(index);
            }}>{expanded ? "Show less output" : "Show full output"}</Button
          >
        {/if}
      {/each}
      {#if fileOutputs.length > 0}
        <ul aria-label="Tool output files" class="mt-3 flex min-w-0 flex-wrap gap-2">
          {#each fileOutputs as file, index (`${tool.id}:file:${index}`)}
            <li
              class="max-w-full truncate rounded-md border px-2 py-1 text-xs text-muted-foreground"
            >
              {safeFilename(file.name, file.uri)} <span aria-label="file type">· {file.mime}</span>
            </li>
          {/each}
        </ul>
      {/if}
      {#if tool.state.status === "completed" && outputText.length === 0 && fileOutputs.length === 0}
        <p class="text-sm text-muted-foreground">Tool finished without a text result.</p>
      {/if}
    </Trace.CollapsibleContent>
  </Trace.Collapsible>
</Trace.Root>
