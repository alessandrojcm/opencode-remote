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
import * as Alert from "./ui/alert/index.js";
import * as Field from "./ui/field/index.js";

type MultiselectField = Extract<Form.Info["fields"][number], { type: "multiselect" }>;

let { app, form }: { app: SessionController; form: Form.Info } = $props();

// Keyed by form.id by the parent; a refresh must not erase an in-progress answer.
let answers = $state<Form.Answer>(untrack(() => initialAnswers(form)));
let fieldErrors = $state<Record<string, string>>({});
let submitError = $state("");
let submitting = $state(false);
const fields = $derived(activeFields(form, answers));

function setValue(key: string, value: Form.Value | undefined) {
  const nextErrors = { ...fieldErrors };
  delete nextErrors[key];
  fieldErrors = nextErrors;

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

function choiceDescription(field: MultiselectField): string {
  const minimum = field.minItems ?? (field.required ? 1 : 0);
  const maximum = field.maxItems;

  if (minimum > 0 && maximum !== undefined) {
    return `Choose between ${minimum} and ${maximum} options.`;
  }

  if (minimum > 0) return `Choose at least ${minimum} option${minimum === 1 ? "" : "s"}.`;

  if (maximum !== undefined) return `Choose up to ${maximum} options.`;

  return "";
}

function toggle(key: string, choice: string, checked: boolean) {
  setValue(
    key,
    checked ? [...choices(key), choice] : choices(key).filter((value) => value !== choice),
  );
}

async function submit(event: SubmitEvent) {
  event.preventDefault();
  submitError = "";

  const invalid = fields.find((field): field is MultiselectField => {
    if (field.type !== "multiselect") return false;

    const count = choices(field.key).length;

    return (
      count < (field.minItems ?? (field.required ? 1 : 0)) || count > (field.maxItems ?? Infinity)
    );
  });

  if (invalid) {
    const minimum = invalid.minItems ?? (invalid.required ? 1 : 0);
    const maximum = invalid.maxItems;

    const countMessage =
      maximum === undefined
        ? `Choose at least ${minimum} option${minimum === 1 ? "" : "s"}`
        : `Choose between ${minimum} and ${maximum} options`;

    fieldErrors = {
      ...fieldErrors,
      [invalid.key]: `${countMessage} for ${invalid.title ?? invalid.key}.`,
    };

    return;
  }

  submitting = true;

  try {
    const accepted = await app.answer(form.id, formAnswer(form, answers));

    if (!accepted) {
      submitError =
        "Your answers are still here. Check the connection and send them again when it is live.";
    }
  } catch {
    submitError =
      "Your answers are still here. Check the connection and send them again when it is live.";
  } finally {
    submitting = false;
  }
}
</script>

<form
  onsubmit={submit}
  class="space-y-5 rounded-xl border bg-card p-4 sm:p-5"
  aria-label={form.title}
>
  <header class="space-y-1">
    <h2 class="text-base font-semibold">{form.title}</h2>
    <p class="text-sm text-muted-foreground">Your answers stay here if sending fails.</p>
  </header>
  {#each fields as field (field.key)}
    {#if field.type === "external"}
      {@const href = safeExternalHref(field.url)}
      <Field.Field class="space-y-2">
        {#if href}
          <a
            class="min-h-11 inline-flex items-center underline underline-offset-4"
            {href}
            target="_blank"
            rel="noreferrer"
          >
            {field.title ?? "Open question"}
          </a>
        {:else}
          <Field.Error>The question contains an unsupported link.</Field.Error>
        {/if}
      </Field.Field>
    {:else if !field.hidden}
      {@const id = `${form.id}-${field.key}`}
      {@const descriptionText = [
        field.description,
        field.type === "multiselect" ? choiceDescription(field) : "",
      ]
        .filter(Boolean)
        .join(" ")}
      {@const descriptionID = descriptionText ? `${id}-description` : undefined}
      {@const errorID = fieldErrors[field.key] ? `${id}-error` : undefined}
      <Field.Field class="space-y-2">
        {#if field.type === "multiselect"}
          <Field.Set
            class="gap-2"
            aria-invalid={Boolean(fieldErrors[field.key])}
            aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
          >
            <Field.Legend class="text-sm font-semibold">
              {field.title ?? field.key}
            </Field.Legend>
            {#each field.options as option (option.value)}<label
                class="flex min-h-11 items-center gap-3 rounded-md px-2 text-sm hover:bg-muted/50"
                ><input
                  type="checkbox"
                  aria-invalid={Boolean(fieldErrors[field.key])}
                  aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
                  checked={choices(field.key).includes(option.value)}
                  onchange={(event) => {
                    toggle(field.key, option.value, event.currentTarget.checked);
                  }}
                />{option.label}</label
              >{/each}
            {#if field.custom}<Field.Label class="text-sm" for={id}
                >Other choices, one per line</Field.Label
              ><textarea
                class="control"
                {id}
                aria-invalid={Boolean(fieldErrors[field.key])}
                aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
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
          </Field.Set>
        {:else}
          <Field.Label class="text-sm font-semibold" for={id}>
            {field.title ?? field.key}
          </Field.Label>
          {#if field.type === "boolean"}
            <select
              class="control"
              {id}
              required={field.required}
              aria-invalid={Boolean(fieldErrors[field.key])}
              aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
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
              aria-invalid={Boolean(fieldErrors[field.key])}
              aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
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
              aria-invalid={Boolean(fieldErrors[field.key])}
              aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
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
              aria-invalid={Boolean(fieldErrors[field.key])}
              aria-describedby={[descriptionID, errorID].filter(Boolean).join(" ") || undefined}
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
        {#if descriptionText}
          <Field.Description id={descriptionID}>{descriptionText}</Field.Description>
        {/if}
        {#if fieldErrors[field.key]}
          <Field.Error id={errorID}>{fieldErrors[field.key]}</Field.Error>
        {/if}
      </Field.Field>
    {/if}
  {/each}
  {#if submitError}
    <Alert.Root variant="destructive" class="p-3">
      <Alert.Title>Answer not sent</Alert.Title>
      <Alert.Description>{submitError}</Alert.Description>
    </Alert.Root>
  {/if}
  <Button
    class="min-h-11"
    type="submit"
    disabled={submitting || app.state.pending || app.state.connection !== "live"}
    >{submitting ? "Sending…" : "Send answer"}</Button
  >
</form>
