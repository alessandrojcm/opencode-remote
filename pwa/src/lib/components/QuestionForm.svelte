<script lang="ts">
import type { Form } from "@opencode/client/effect";
import { untrack } from "svelte";
import type { SessionController } from "../session/controller.svelte.js";
import {
  activeFields,
  answerValue,
  formAnswer,
  initialAnswers,
  safeExternalHref,
} from "../session/forms.js";
import { Button } from "./ui/button/index.js";

let { app, form }: { app: SessionController; form: Form.Info } = $props();

// Keyed by form.id by the parent; a refresh must not erase an in-progress answer.
let answers = $state<Form.Answer>(untrack(() => initialAnswers(form)));
let error = $state("");
const fields = $derived(activeFields(form, answers));

function setValue(key: string, value: Form.Value | undefined) {
  if (value === undefined) {
    const next = { ...answers };
    delete next[key];
    answers = next;
  } else answers = { ...answers, [key]: value };
}

function choices(key: string): string[] {
  const value = answerValue(answers, key);

  return Array.isArray(value) ? value : [];
}

function toggle(key: string, choice: string, checked: boolean) {
  setValue(
    key,
    checked ? [...choices(key), choice] : choices(key).filter((value) => value !== choice),
  );
}

async function submit(event: SubmitEvent) {
  event.preventDefault();
  error = "";

  const invalid = fields.find(
    (field) =>
      field.type === "multiselect" &&
      (choices(field.key).length < (field.minItems ?? (field.required ? 1 : 0)) ||
        choices(field.key).length > (field.maxItems ?? Infinity)),
  );

  if (invalid) {
    error = `Check the number of choices for ${invalid.title ?? invalid.key}.`;

    return;
  }

  await app.answer(form.id, formAnswer(form, answers));
}
</script>

<form onsubmit={submit} class="space-y-4 rounded-lg border bg-card p-4" aria-label={form.title}>
  <h2 class="text-lg font-semibold">{form.title}</h2>
  {#each fields as field (field.key)}
    {#if field.type === "external"}
      {@const href = safeExternalHref(field.url)}
      {#if href}<a class="underline" {href} target="_blank" rel="noreferrer"
          >{field.title ?? "Open question"}</a
        >{:else}<p role="alert">The question contains an unsupported link.</p>{/if}
    {:else if !field.hidden}
      {@const id = `${form.id}-${field.key}`}
      <div class="space-y-2">
        {#if field.type === "multiselect"}
          <fieldset class="space-y-2">
            <legend class="text-sm font-semibold">{field.title ?? field.key}</legend>
            {#each field.options as option (option.value)}<label class="flex items-center gap-2"
                ><input
                  type="checkbox"
                  checked={choices(field.key).includes(option.value)}
                  onchange={(event) => {
                    toggle(field.key, option.value, event.currentTarget.checked);
                  }}
                />{option.label}</label
              >{/each}
            {#if field.custom}<label class="block text-sm" for={id}
                >Other choices, one per line</label
              ><textarea
                class="control"
                {id}
                oninput={(event) => {
                  const known = choices(field.key).filter((value) =>
                    field.options.some((option) => option.value === value),
                  );
                  setValue(field.key, [
                    ...known,
                    ...event.currentTarget.value
                      .split("\n")
                      .map((value) => value.trim())
                      .filter(Boolean),
                  ]);
                }}></textarea>{/if}
          </fieldset>
        {:else}
          <label class="block text-sm font-semibold" for={id}>{field.title ?? field.key}</label>
          {#if field.type === "boolean"}
            <select
              class="control"
              {id}
              required={field.required}
              value={String(answerValue(answers, field.key) ?? "")}
              onchange={(event) => {
                setValue(
                  field.key,
                  event.currentTarget.value === ""
                    ? undefined
                    : event.currentTarget.value === "true",
                );
              }}
              ><option value="">Choose an answer</option><option value="true">Yes</option><option
                value="false">No</option
              ></select
            >
          {:else if field.type === "number" || field.type === "integer"}
            <input
              class="control"
              {id}
              type="number"
              min={field.minimum}
              max={field.maximum}
              step={field.type === "integer" ? 1 : "any"}
              required={field.required}
              value={String(answerValue(answers, field.key) ?? "")}
              oninput={(event) => {
                setValue(
                  field.key,
                  event.currentTarget.value === "" ? undefined : event.currentTarget.valueAsNumber,
                );
              }}
            />
          {:else if field.options?.length && !field.custom}
            <select
              class="control"
              {id}
              required={field.required}
              value={String(answerValue(answers, field.key) ?? "")}
              onchange={(event) => {
                setValue(field.key, event.currentTarget.value);
              }}
              ><option value="">Choose an answer</option
              >{#each field.options as option (option.value)}<option value={option.value}
                  >{option.label}</option
                >{/each}</select
            >
          {:else}
            <input
              class="control"
              {id}
              type={field.format === "email" ? "email" : field.format === "uri" ? "url" : "text"}
              placeholder={field.placeholder}
              required={field.required}
              minlength={field.minLength}
              maxlength={field.maxLength}
              pattern={field.pattern}
              list={field.options?.length ? `${id}-options` : undefined}
              value={String(answerValue(answers, field.key) ?? "")}
              oninput={(event) => {
                setValue(field.key, event.currentTarget.value);
              }}
            />
            {#if field.options?.length}<datalist id={`${id}-options`}
                >{#each field.options as option (option.value)}<option value={option.value}
                    >{option.label}</option
                  >{/each}</datalist
              >{/if}
          {/if}
        {/if}
        {#if field.description}<p class="text-sm text-muted-foreground">{field.description}</p>{/if}
      </div>
    {/if}
  {/each}
  {#if error}<p role="alert">{error}</p>{/if}
  <Button type="submit" disabled={app.state.pending || app.state.connection !== "live"}
    >Send answer</Button
  >
</form>
