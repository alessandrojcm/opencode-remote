<script lang="ts">
import type { SessionController } from "../session/controller.svelte.js";
import { Button } from "./ui/button/index.js";
import { Badge } from "./ui/badge/index.js";
import * as Field from "./ui/field/index.js";
import QuestionForm from "./QuestionForm.svelte";

let { app }: { app: SessionController } = $props();
const disabled = $derived(app.state.pending || app.state.connection !== "live");
</script>

{#if app.state.permissions.length || app.state.forms.length}
  <section aria-label="Waiting for you" class="space-y-4">
    {#each app.state.permissions as permission (permission.id)}
      <article class="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
        <header class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-base font-semibold">Allow {permission.action}?</h2>
          <Badge variant="secondary">Waiting for approval</Badge>
        </header>
        {#if permission.message}<p class="text-sm text-muted-foreground">
            {permission.message}
          </p>{/if}
        {#if permission.resources.length}
          <Field.Set class="gap-2 rounded-lg bg-muted/50 p-3">
            <Field.Legend class="text-sm font-medium">Requested resources</Field.Legend>
            <ul class="space-y-1">
              {#each permission.resources as resource, index (index)}<li
                  class="break-words font-mono text-sm text-muted-foreground"
                >
                  {resource}
                </li>{/each}
            </ul>
          </Field.Set>
        {/if}
        <div class="flex flex-wrap gap-2">
          <Button
            class="min-h-11"
            {disabled}
            onclick={() => {
              void app.permission(permission.id, "once");
            }}>Allow once</Button
          >
          <Button
            class="min-h-11"
            {disabled}
            variant="outline"
            onclick={() => {
              void app.permission(permission.id, "always");
            }}>Always allow</Button
          >
          <Button
            class="min-h-11"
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
