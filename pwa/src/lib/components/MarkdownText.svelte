<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";

let { app, text }: { app: SessionController; text: string } = $props();
const rendered = $derived(app.markdown(text));
</script>

<div class="markdown min-w-0 break-words">
  {#await rendered}<p class="whitespace-pre-wrap">{text}</p>
  {:then html}
    {#if html}
      <!-- Only Markdown.render's final DOMPurify output reaches this sink. -->
      {@html html}
    {:else}<p class="whitespace-pre-wrap">{text}</p>{/if}
  {/await}
</div>

<style>
.markdown :global(p),
.markdown :global(pre),
.markdown :global(ul),
.markdown :global(ol),
.markdown :global(blockquote) {
  margin-block: 0.75rem;
}
.markdown :global(pre) {
  overflow-x: auto;
  max-width: 100%;
  padding: 0.75rem;
  border-radius: 0.5rem;
  font-size: 0.875rem;
  line-height: 1.25rem;
  font-family: var(--font-mono);
}
.markdown :global(.shiki) {
  color: var(--shiki-light);
  background-color: var(--shiki-light-bg);
}
.markdown :global(.shiki span) {
  color: var(--shiki-light);
  background-color: transparent;
}
:global(.dark) .markdown :global(.shiki) {
  color: var(--shiki-dark);
  background-color: var(--shiki-dark-bg);
}
:global(.dark) .markdown :global(.shiki span) {
  color: var(--shiki-dark);
}
.markdown :global(pre.shiki),
:global(.dark) .markdown :global(pre.shiki) {
  background-color: var(--card);
  border: 1px solid var(--border);
}
.markdown :global(table) {
  display: block;
  overflow-x: auto;
}
.markdown :global(th),
.markdown :global(td) {
  padding: 0.5rem;
  border: 1px solid var(--border);
}
.markdown :global(ul) {
  list-style: disc;
  padding-left: 1.5rem;
}
.markdown :global(ol) {
  list-style: decimal;
  padding-left: 1.5rem;
}
.markdown :global(a) {
  text-decoration: underline;
}
.markdown :global(em) {
  font-style: normal;
}
.markdown :global(h1),
.markdown :global(h2),
.markdown :global(h3),
.markdown :global(h4) {
  font-size: 1.125rem;
  line-height: 1.75rem;
  font-weight: 600;
  margin-block: 1rem;
}
</style>
