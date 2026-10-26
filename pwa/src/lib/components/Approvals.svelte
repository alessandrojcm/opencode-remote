<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";
import QuestionForm from "./QuestionForm.svelte";

let { app }: { app: SessionController } = $props();
const disabled = $derived(app.state.pending || app.state.connection !== "live");
</script>

{#if app.state.permissions.length || app.state.forms.length}
  <section aria-label="Waiting for you" class="space-y-4">
    {#each app.state.permissions as permission (permission.id)}
      <article class="space-y-3 rounded-lg border bg-card p-4">
        <h2 class="text-lg font-semibold">Allow {permission.action}?</h2>
        {#if permission.message}<p>{permission.message}</p>{/if}
        <ul class="space-y-2">
          {#each permission.resources as resource, index (index)}<li
              class="break-words font-mono text-sm"
            >
              {resource}
            </li>{/each}
        </ul>
        <div class="flex flex-wrap gap-2">
          <Button
            {disabled}
            onclick={() => {
              void app.permission(permission.id, "once");
            }}>Allow once</Button
          >
          <Button
            {disabled}
            variant="outline"
            onclick={() => {
              void app.permission(permission.id, "always");
            }}>Always allow</Button
          >
          <Button
            {disabled}
            variant="outline"
            onclick={() => {
              void app.permission(permission.id, "reject");
            }}>Reject</Button
          >
        </div>
      </article>
    {/each}
    {#each app.state.forms as form (form.id)}<QuestionForm {app} {form} />{/each}
  </section>
{/if}
