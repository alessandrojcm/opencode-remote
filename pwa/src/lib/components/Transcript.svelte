<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import MarkdownText from "./MarkdownText.svelte";
import { Button } from "./ui/button/index.js";
import type { SessionMessage } from "@opencode/client/effect";

let { app }: { app: SessionController } = $props();
let confirming = $state<SessionMessage.ID>();
let reverting = $state(false);
let revertError = $state("");
let revertOutcome = $state("");

const messages = $derived.by(() => {
  const boundary = app.state.session?.revert?.messageID;
  const index = boundary ? app.state.messages.findIndex((message) => message.id === boundary) : -1;

  return index < 0 ? app.state.messages : app.state.messages.slice(0, index);
});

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
</script>

<section aria-label="Transcript" class="min-w-0 flex-1 space-y-6">
  {#if revertError}<p role="alert">{revertError}</p>{/if}
  {#if revertOutcome}<p role="status">{revertOutcome}</p>{/if}
  {#if app.state.session?.revert}<div class="space-y-2 rounded-lg border p-3">
      <p role="status" class="text-sm">
        This Session is staged at an earlier message. Later messages are hidden. Sending a new
        message commits the rewind and permanently removes later messages.
      </p>
      {#if !revertOutcome && !app.state.session.revert.files?.length}<p class="text-sm">
          No file restoration was demonstrated. Snapshots may be absent, or there may be no file
          differences.
        </p>{/if}<Button
        variant="outline"
        disabled={reverting || app.state.running}
        onclick={() => {
          void undo();
        }}>Undo staged revert</Button
      >
    </div>{/if}
  {#each messages as message (message.id)}
    <article class={["min-w-0 space-y-3 rounded-lg p-4", { "bg-muted": message.type === "user" }]}>
      {#if message.type === "assistant"}
        <h2 class="text-sm font-semibold">{message.agent}</h2>
        {#each message.content as part, index (index)}
          {#if part.type === "text"}<MarkdownText {app} text={part.text} />
          {:else if part.type === "reasoning"}<details>
              <summary class="text-sm text-muted-foreground">Reasoning</summary><MarkdownText
                {app}
                text={part.text}
              />
            </details>
          {:else if part.type === "tool"}<details>
              <summary class="text-sm font-semibold">{part.name} · {part.state.status}</summary>
              <pre class="overflow-auto whitespace-pre-wrap break-words text-sm">{JSON.stringify(
                  part.state,
                  null,
                  2,
                )}</pre>
            </details>{/if}
        {/each}
        {#if message.error}<p role="alert">
            The agent could not finish this step. {message.error.message}
          </p>{/if}
      {:else if message.type === "user"}<h2 class="text-sm font-semibold">You</h2>
        <p class="whitespace-pre-wrap break-words">{message.text}</p>
        {#if confirming === message.id}
          <p class="text-sm">
            Stage a rewind to this message? Later messages will be hidden. Sending a new message
            commits the rewind and permanently removes them. File restoration depends on available
            snapshots.
          </p>
          <div class="flex gap-2">
            <Button
              disabled={reverting || app.state.running}
              onclick={() => {
                void revert(message.id);
              }}>Confirm revert</Button
            ><Button
              variant="outline"
              disabled={reverting}
              onclick={() => {
                confirming = undefined;
              }}>Cancel</Button
            >
          </div>
        {:else}<Button
            variant="outline"
            disabled={app.state.running || app.state.connection !== "live"}
            onclick={() => {
              confirming = message.id;
              revertError = "";
            }}>Revert to here</Button
          >{/if}
      {:else if message.type === "idle"}<p class="text-sm text-muted-foreground">
          Turn {message.outcome}
        </p>
      {:else if message.type === "shell"}<p class="text-sm">Shell · {message.status}</p>
        <pre class="overflow-auto text-sm">{message.command}</pre>
      {:else if message.type === "compaction"}<p class="text-sm">
          Context compaction · {message.status}
        </p>
      {:else if "text" in message}<MarkdownText {app} text={message.text} />
      {:else if message.type === "agent-switched"}<p class="text-sm text-muted-foreground">
          Agent changed to {message.agent}
        </p>
      {:else if message.type === "model-switched"}<p class="text-sm text-muted-foreground">
          Model changed to {message.model.id}
        </p>
      {:else if message.type === "location-switched"}<p class="text-sm text-muted-foreground">
          Working copy changed to {message.location.directory}
        </p>{/if}
    </article>
  {:else}<p class="py-8 text-muted-foreground">
      Start with a task for this Project. Your Session stays on the Brain when you leave.
    </p>{/each}
</section>
