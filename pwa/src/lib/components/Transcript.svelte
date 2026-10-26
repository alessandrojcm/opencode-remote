<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import MarkdownText from "./MarkdownText.svelte";

let { app }: { app: SessionController } = $props();
</script>

<section aria-label="Transcript" class="min-w-0 flex-1 space-y-6">
  {#each app.state.messages as message (message.id)}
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
