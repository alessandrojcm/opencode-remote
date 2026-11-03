<script lang="ts">
import { Sparkles } from "@lucide/svelte";
import type { SessionMessage } from "@opencode/client/effect";
import { onMount } from "svelte";
import MarkdownText from "./MarkdownText.svelte";
import type { SessionController } from "../session/controller.svelte.js";
import * as Trace from "./ui/trace/index.js";
import { Badge } from "./ui/badge/index.js";

type Reasoning = Extract<SessionMessage.Assistant["content"][number], { type: "reasoning" }>;

let { app, part }: { app: SessionController; part: Reasoning } = $props();
let open = $state(false);

onMount(() => {
  open = part.time?.completed === undefined;
});
</script>

<Trace.Root>
  <Trace.Collapsible bind:open>
    <Trace.CollapsibleTrigger aria-label={open ? "Collapse reasoning" : "Expand reasoning"}>
      <Trace.Line status={part.time?.completed === undefined ? "running" : undefined}>
        <Trace.Icon><Sparkles /></Trace.Icon>
        <Trace.Title>{part.time?.completed === undefined ? "Thinking" : "Reasoning"}</Trace.Title>
        <Badge variant={part.time?.completed === undefined ? "secondary" : "outline"}>
          {part.time?.completed === undefined ? "Running" : "Complete"}
        </Badge>
      </Trace.Line>
    </Trace.CollapsibleTrigger>
    <Trace.CollapsibleContent>
      <MarkdownText {app} text={part.text} />
    </Trace.CollapsibleContent>
  </Trace.Collapsible>
</Trace.Root>
