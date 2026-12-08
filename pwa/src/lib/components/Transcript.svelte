<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import type { SessionMessage } from "@opencode/client/effect";
import { onDestroy } from "svelte";
import MarkdownText from "./MarkdownText.svelte";
import CodeBlock from "./CodeBlock.svelte";
import ReasoningTrace from "./ReasoningTrace.svelte";
import ToolActivity from "./ToolActivity.svelte";
import * as Message from "./ui/message/index.js";
import * as Bubble from "./ui/bubble/index.js";
import * as MessageScroller from "./ui/message-scroller/index.js";
import { Button } from "./ui/button/index.js";
import { Badge } from "./ui/badge/index.js";
import * as Alert from "./ui/alert/index.js";
import * as Empty from "./ui/empty/index.js";
import { Paperclip, Copy } from "@lucide/svelte";
import { assistantCopyText } from "./transcript-tools.js";

let { app, scroll = false }: { app: SessionController; scroll?: boolean } = $props();
let confirming = $state<SessionMessage.ID>();
let reverting = $state(false);
let revertError = $state("");
let revertOutcome = $state("");
let copiedMessageID = $state<SessionMessage.ID>();
let copyErrorID = $state<SessionMessage.ID>();
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const messages = $derived.by(() => {
  const boundary = app.state.session?.revert?.messageID;
  const index = boundary ? app.state.messages.findIndex((message) => message.id === boundary) : -1;

  return index < 0 ? app.state.messages : app.state.messages.slice(0, index);
});

const latestMessageID = $derived(messages.at(-1)?.id);

function errorGuidance(type: string): string {
  if (type.toLowerCase().includes("auth")) {
    return "Check the provider's authentication and model access before sending another request.";
  }

  if (type.toLowerCase().startsWith("provider.")) {
    return "Check the provider and model configuration before sending another request.";
  }

  return "Review the error details before deciding whether to try again.";
}

async function revert(messageID: SessionMessage.ID) {
  const session = app.state.session;

  if (!session) return;
  reverting = true;
  revertError = "";

  try {
    const result = await app.revert(app.state.directory, session.id, messageID);
    revertOutcome = result.files?.length
      ? `OpenCode reported ${result.files.length} file changes in the staged rewind.`
      : "No file restoration was demonstrated. Snapshots may be absent, or there may be no file differences.";
    confirming = undefined;
  } catch {
    revertError =
      "Could not revert this step. The Session may be busy or its old snapshots may be unavailable after a Reset.";
  } finally {
    reverting = false;
  }
}

async function undo() {
  const session = app.state.session;

  if (!session) return;
  reverting = true;
  revertError = "";

  try {
    await app.clearRevert(app.state.directory, session.id);
    revertOutcome = "";
  } catch {
    revertError = "Could not undo the staged revert. Try again.";
  } finally {
    reverting = false;
  }
}

async function copyMessage(messageID: SessionMessage.ID, text: string) {
  if (!text.trim()) return;

  try {
    await navigator.clipboard.writeText(text);
    copiedMessageID = messageID;
    copyErrorID = undefined;

    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copiedMessageID = undefined;
      copyTimer = undefined;
    }, 1800);
  } catch {
    copyErrorID = messageID;
  }
}

function attachmentName(file: NonNullable<SessionMessage.User["files"]>[number]): string {
  if (file.name) return file.name;

  if (file.source.type === "uri") return file.source.uri.split(/[\\/]/).pop() || file.mime;

  return file.mime;
}

onDestroy(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

{#snippet transcriptRow(message: SessionMessage.Info)}
  {@const isUser = message.type === "user"}
  {@const isLatestAssistant = message.type === "assistant" && message.id === latestMessageID}
  <article
    class="min-w-0"
    aria-label={isUser
      ? "Your message"
      : message.type === "assistant"
        ? "Assistant message"
        : `${message.type} event`}
  >
    <Message.Root align={isUser ? "end" : "start"} class="min-w-0">
      <Message.Content
        class={isUser
          ? "ml-auto min-w-0 max-w-[min(92%,48rem)] gap-1.5"
          : "min-w-0 max-w-[72ch] gap-1.5"}
      >
        <Message.Header class="flex min-h-10 items-center justify-between gap-2 px-1">
          <span class="min-w-0 truncate font-semibold text-foreground">
            {#if isUser}You{:else if message.type === "assistant"}{message.agent}{:else if message.type === "shell"}Sandbox
              shell{:else if message.type === "skill"}Skill{:else}OpenCode{/if}
          </span>
          {#if message.type === "assistant" && isLatestAssistant && app.state.running}
            <Badge variant="secondary">Working</Badge>
          {/if}
          {#if message.type === "assistant" && message.content.some((part) => part.type === "text")}
            <Button
              variant="ghost"
              size="sm"
              class="min-h-11 min-w-11 shrink-0"
              aria-label={copiedMessageID === message.id ? "Message copied" : "Copy message"}
              onclick={() => {
                void copyMessage(message.id, assistantCopyText(message));
              }}
            >
              {#if copiedMessageID === message.id}Copied{:else}<Copy aria-hidden="true" />{/if}
            </Button>
          {:else if isUser}
            <Button
              variant="ghost"
              size="sm"
              class="min-h-11 min-w-11 shrink-0"
              aria-label={copiedMessageID === message.id ? "Message copied" : "Copy message"}
              onclick={() => {
                void copyMessage(message.id, message.text);
              }}
            >
              {#if copiedMessageID === message.id}Copied{:else}<Copy aria-hidden="true" />{/if}
            </Button>
          {/if}
        </Message.Header>
        {#if copyErrorID === message.id}<p role="status" class="px-1 text-xs text-muted-foreground">
            Clipboard access is unavailable.
          </p>{/if}
        {#if message.type === "assistant"}
          {#each message.content as part, index (`${message.id}:${part.type}:${index}`)}
            {#if part.type === "text"}
              <Bubble.Root variant="ghost" class="max-w-full">
                <Bubble.Content class="min-w-0 max-w-full px-1 py-0">
                  <MarkdownText {app} text={part.text} />
                </Bubble.Content>
              </Bubble.Root>
            {:else if part.type === "reasoning"}
              <ReasoningTrace {app} {part} />
            {:else if part.type === "tool"}
              <ToolActivity {app} tool={part} />
            {/if}
          {/each}
          {#if message.error}
            {@render errorNotice(message.error.type, message.error.message)}
          {/if}
        {:else if isUser}
          <Bubble.Root variant="muted" align="end" class="max-w-full">
            <Bubble.Content class="min-w-0 max-w-full">
              <p class="whitespace-pre-wrap break-words">{message.text}</p>
              {#if message.files?.length}
                <ul aria-label="Attached files" class="mt-2 flex min-w-0 flex-wrap gap-1.5">
                  {#each message.files as file, index (`${message.id}:file:${index}`)}
                    <li class="max-w-full truncate">
                      <Badge variant="outline" class="max-w-full truncate">
                        <Paperclip
                          class="mr-1 inline-block size-3"
                          aria-hidden="true"
                        />{attachmentName(file)}
                      </Badge>
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if message.skills?.length}
                <ul aria-label="Invoked skills" class="mt-2 flex flex-wrap gap-1.5">
                  {#each message.skills as skill (skill.id)}
                    <li>
                      <Badge variant="outline">Skill · {skill.name}</Badge>
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if message.agents?.length}
                <ul aria-label="Invoked agents" class="mt-2 flex flex-wrap gap-1.5">
                  {#each message.agents as agent (agent.name)}
                    <li>
                      <Badge variant="outline">Agent · {agent.name}</Badge>
                    </li>
                  {/each}
                </ul>
              {/if}
            </Bubble.Content>
          </Bubble.Root>
          {#if confirming === message.id}
            <p class="mt-2 max-w-[72ch] text-sm text-muted-foreground">
              Stage a rewind to this message? Later messages will be hidden. Sending a new message
              commits the rewind and permanently removes them. File restoration depends on available
              snapshots.
            </p>
            <div class="mt-2 flex gap-2">
              <Button
                class="min-h-11"
                disabled={reverting || app.state.running}
                onclick={() => {
                  void revert(message.id);
                }}>Confirm revert</Button
              ><Button
                class="min-h-11"
                variant="outline"
                disabled={reverting}
                onclick={() => {
                  confirming = undefined;
                }}>Cancel</Button
              >
            </div>
          {:else}
            <Button
              class="mt-2 min-h-11"
              variant="outline"
              disabled={app.state.running || app.state.connection !== "live"}
              onclick={() => {
                confirming = message.id;
                revertError = "";
              }}>Revert to here</Button
            >
          {/if}
        {:else if message.type === "idle"}
          {#if message.outcome === "failed" && message.error}
            {@render errorNotice(message.error.type, message.error.message)}
          {:else}
            <p class="px-1 text-sm text-muted-foreground">Turn {message.outcome}</p>
          {/if}
        {:else if message.type === "shell"}
          <div class="min-w-0 space-y-2">
            <p class="px-1 text-sm text-muted-foreground">Shell · {message.status}</p>
            <CodeBlock {app} code={message.command} language="bash" />
            {#if message.output?.output}<CodeBlock {app} code={message.output.output} />{/if}
          </div>
        {:else if message.type === "compaction"}
          <p class="px-1 text-sm text-muted-foreground">Context compaction · {message.status}</p>
        {:else if message.type === "skill"}
          <details class="min-w-0 rounded-lg border p-3">
            <summary class="cursor-pointer text-sm font-medium">Used skill · {message.name}</summary
            >
            <div class="mt-3"><MarkdownText {app} text={message.text} /></div>
          </details>
        {:else if message.type === "agent-switched"}
          <p class="px-1 text-sm text-muted-foreground">Agent changed to {message.agent}</p>
        {:else if message.type === "model-switched"}
          <p class="px-1 text-sm text-muted-foreground">Model changed to {message.model.id}</p>
        {:else if message.type === "location-switched"}
          <p class="px-1 text-sm text-muted-foreground">
            Working copy changed to {message.location.directory}
          </p>
        {:else if "text" in message}
          <Bubble.Root variant="ghost" class="max-w-full">
            <Bubble.Content class="min-w-0 max-w-full px-1 py-0"
              ><MarkdownText {app} text={message.text} /></Bubble.Content
            >
          </Bubble.Root>
        {/if}
      </Message.Content>
    </Message.Root>
  </article>
{/snippet}

{#snippet errorNotice(type: string, detail: string)}
  <Alert.Root variant="destructive" class="max-w-[72ch]">
    <Alert.Title>Turn failed · {type}</Alert.Title>
    <Alert.Description class="space-y-1">
      <p class="break-words text-foreground">{detail}</p>
      <p>{errorGuidance(type)}</p>
    </Alert.Description>
  </Alert.Root>
{/snippet}

{#snippet revertErrorMarker()}
  <p role="alert" class="rounded-lg border border-destructive/50 p-3 text-sm text-destructive">
    {revertError}
  </p>
{/snippet}

{#snippet revertOutcomeMarker()}
  <p role="status" class="rounded-lg border p-3 text-sm">{revertOutcome}</p>
{/snippet}

{#snippet stagedRevertMarker()}
  <div class="space-y-2 rounded-lg border p-3">
    <p role="status" class="text-sm">
      This Session is staged at an earlier message. Later messages are hidden. Sending a new message
      commits the rewind and permanently removes later messages.
    </p>
    {#if !revertOutcome && !app.state.session?.revert?.files?.length}
      <p class="text-sm">
        No file restoration was demonstrated. Snapshots may be absent, or there may be no file
        differences.
      </p>
    {/if}
    <Button
      variant="outline"
      class="min-h-11"
      disabled={reverting || app.state.running}
      onclick={() => {
        void undo();
      }}>Undo staged revert</Button
    >
  </div>
{/snippet}

{#snippet emptyTranscriptMarker()}
  <Empty.Root class="min-h-48 border-0 px-4 py-8">
    <Empty.Header>
      <Empty.Title>No messages yet</Empty.Title>
      <Empty.Description>
        Send a task or question from the message box below. Your Session stays on the Brain when you
        leave.
      </Empty.Description>
    </Empty.Header>
  </Empty.Root>
{/snippet}

{#snippet transcriptContent()}
  {#if revertError}
    {#if scroll}
      <MessageScroller.Item messageId="transcript:revert-error"
        >{@render revertErrorMarker()}</MessageScroller.Item
      >
    {:else}
      {@render revertErrorMarker()}
    {/if}
  {/if}
  {#if revertOutcome}
    {#if scroll}
      <MessageScroller.Item messageId="transcript:revert-outcome"
        >{@render revertOutcomeMarker()}</MessageScroller.Item
      >
    {:else}
      {@render revertOutcomeMarker()}
    {/if}
  {/if}
  {#if app.state.session?.revert}
    {#if scroll}
      <MessageScroller.Item messageId="transcript:staged-revert"
        >{@render stagedRevertMarker()}</MessageScroller.Item
      >
    {:else}
      {@render stagedRevertMarker()}
    {/if}
  {/if}
  {#each messages as message (message.id)}
    {#if scroll}
      <MessageScroller.Item messageId={message.id} scrollAnchor={message.type === "user"}>
        {@render transcriptRow(message)}
      </MessageScroller.Item>
    {:else}
      {@render transcriptRow(message)}
    {/if}
  {:else}
    {#if scroll}
      <MessageScroller.Item messageId="transcript:empty"
        >{@render emptyTranscriptMarker()}</MessageScroller.Item
      >
    {:else}
      {@render emptyTranscriptMarker()}
    {/if}
  {/each}
{/snippet}

{#if scroll}
  {@render transcriptContent()}
{:else}
  <section aria-label="Transcript" class="min-w-0 flex-1 space-y-5">
    {@render transcriptContent()}
  </section>
{/if}
