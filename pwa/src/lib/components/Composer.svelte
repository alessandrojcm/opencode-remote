<script lang="ts">
import { onDestroy, tick } from "svelte";
import type { FileSystem, Skill } from "@opencode/client/effect";
import type { SessionCommandInput, SessionPromptInput } from "@opencode/client/effect/api";
import type { SessionController } from "../session/controller.svelte.js";
import {
  composerTrigger,
  fileAttachmentUri,
  inlineFileAttachment,
  MAX_GATEWAY_BODY_BYTES,
  parseSlashCommand,
  replaceTrigger,
  serializedRequestBodyBytes,
  type ComposerTrigger,
} from "../session/composer.js";
import * as Field from "#lib/components/ui/field/index.js";
import * as InputGroup from "#lib/components/ui/input-group/index.js";
import ContextChip from "./ContextChip.svelte";
import { Button } from "#lib/components/ui/button/index.js";
import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
import * as Alert from "#lib/components/ui/alert/index.js";
import SessionSelections from "./SessionSelections.svelte";
import { Plus, ArrowUp, Square, Paperclip, AtSign, Sparkles, Terminal, X } from "@lucide/svelte";

type PromptContext = Pick<SessionPromptInput, "skills" | "agents" | "files">;

type SkillAttachment = NonNullable<PromptContext["skills"]>[number];

type AgentAttachment = NonNullable<PromptContext["agents"]>[number];

type FileAttachment = NonNullable<PromptContext["files"]>[number];

type Suggestion =
  | {
      readonly key: string;
      readonly kind: "command";
      readonly name: string;
      readonly description?: string;
    }
  | { readonly key: string; readonly kind: "skill"; readonly skill: Skill.Info }
  | { readonly key: string; readonly kind: "agent"; readonly name: string }
  | { readonly key: string; readonly kind: "file"; readonly path: string };

let { app }: { app: SessionController } = $props();
let draft = $state("");
let trigger = $state<ComposerTrigger>();
let activeSuggestion = $state(0);
let suggestions = $state.raw<readonly Suggestion[]>([]);
let inlineFiles = $state.raw<readonly FileSystem.Entry[]>([]);
let inlineSearchError = $state("");
let inlineSearchBusy = $state(false);
let manualQuery = $state("");
let manualCandidates = $state.raw<readonly FileSystem.Entry[]>([]);
let manualSearchError = $state("");
let manualSearchBusy = $state(false);
let pickingFiles = $state(false);
let pickingSkills = $state(false);
let paths = $state<string[]>([]);
let skills = $state<SkillAttachment[]>([]);
let agents = $state<AgentAttachment[]>([]);
let files = $state<FileAttachment[]>([]);
let localFiles = $state<FileAttachment[]>([]);
let fileInput = $state<HTMLInputElement | null>(null);
let sending = $state(false);
let sendError = $state("");
let shellMode = $state(false);
let approvedRevision = $state<number>();
let textarea = $state<HTMLTextAreaElement | null>(null);

let inlineSearchTimer: ReturnType<typeof setTimeout> | undefined;
let inlineSearchID = 0;
let manualSearchID = 0;
const disabled = $derived(app.state.pending || app.state.connection !== "live" || sending);

const suggestionsOpen = $derived(
  trigger !== undefined && (trigger.kind === "context" || suggestions.length > 0),
);

const confirmSend = $derived(
  app.state.session?.revert !== undefined && approvedRevision === app.revertRevision,
);

const availableSkills = $derived(app.state.skills);

function registerFileInput(element: HTMLInputElement) {
  fileInput = element;

  return () => {
    if (fileInput === element) fileInput = null;
  };
}

function positionSuggestions(node: HTMLElement) {
  const viewport = window.visualViewport;

  const place = () => {
    const rect = textarea?.getBoundingClientRect();

    if (!rect) return;
    node.style.left = `${rect.left}px`;
    node.style.bottom = `${window.innerHeight - rect.top + 8}px`;
    node.style.width = `${rect.width}px`;
    node.style.maxHeight = `${Math.min(256, Math.max(48, rect.top - (viewport?.offsetTop ?? 0) - 12))}px`;
  };

  place();
  node.showPopover();
  const resize = new ResizeObserver(place);

  if (textarea) resize.observe(textarea);
  window.addEventListener("resize", place);
  viewport?.addEventListener("resize", place);

  return () => {
    resize.disconnect();
    window.removeEventListener("resize", place);
    viewport?.removeEventListener("resize", place);

    if (node.isConnected && node.matches(":popover-open")) node.hidePopover();
  };
}

function currentMention<T extends { readonly mention?: FileAttachment["mention"] }>(
  item: T,
  text: string,
): T {
  const original = item.mention;
  const start = original ? text.indexOf(original.text) : -1;

  return {
    ...item,
    mention:
      original && start >= 0
        ? { ...original, start, end: start + original.text.length }
        : undefined,
  };
}

function contextSnapshot(inlineFiles = localFiles, text = draft.trim()): PromptContext {
  return {
    skills: skills.map((item) => currentMention(item, text)),
    agents: agents.map((item) => currentMention(item, text)),
    files: [
      ...files.map((item) => currentMention(item, text)),
      ...inlineFiles.map((item) => ({ ...item })),
    ],
  };
}

function promptInput(text: string, context: PromptContext): SessionPromptInput | undefined {
  const sessionID = app.state.session?.id;

  if (!sessionID) return;

  return {
    sessionID,
    text,
    skills: context.skills,
    agents: context.agents,
    files: [
      ...paths.map((path) => ({ uri: fileAttachmentUri(app.state.directory, path), name: path })),
      ...(context.files ?? []),
    ],
  };
}

function commandInput(
  name: string,
  text: string,
  context: PromptContext,
): SessionCommandInput | undefined {
  const sessionID = app.state.session?.id;

  if (!sessionID) return;

  return {
    sessionID,
    name,
    text,
    skills: context.skills,
    agents: context.agents,
    files: [
      ...paths.map((path) => ({ uri: fileAttachmentUri(app.state.directory, path), name: path })),
      ...(context.files ?? []),
    ],
  };
}

function closeSuggestions() {
  trigger = undefined;
  suggestions = [];
  inlineSearchError = "";
  inlineSearchBusy = false;
  inlineSearchID++;

  if (inlineSearchTimer) clearTimeout(inlineSearchTimer);
}

function filteredSuggestions(current: ComposerTrigger | undefined): Suggestion[] {
  if (!current) return [];
  const query = current.query.toLocaleLowerCase();

  if (current.kind === "command") {
    const commands: Extract<Suggestion, { kind: "command" }>[] = [];

    for (const command of [
      { name: "new", description: "Start a new Session" },
      { name: "compact", description: "Summarize this Session" },
    ])
      commands.push({ ...command, key: `builtin:${command.name}`, kind: "command" });

    for (const command of app.state.commands)
      if (command.name !== "new" && command.name !== "compact")
        commands.push({
          key: `command:${command.name}`,
          kind: "command",
          name: command.name,
          description: command.description,
        });

    return commands.filter((command) => command.name.toLocaleLowerCase().startsWith(query));
  }

  const skillSuggestions: Suggestion[] = availableSkills.flatMap((skill) =>
    `${skill.id} ${skill.name} ${skill.description ?? ""}`.toLocaleLowerCase().includes(query)
      ? [{ key: `skill:${skill.id}`, kind: "skill", skill }]
      : [],
  );

  const agentSuggestions: Suggestion[] = app.state.agents.flatMap((agent) =>
    !agent.hidden && agent.mode !== "primary" && agent.name.toLocaleLowerCase().includes(query)
      ? [{ key: `agent:${agent.name}`, kind: "agent", name: agent.name }]
      : [],
  );

  const fileSuggestions: Suggestion[] = inlineFiles.flatMap((file) =>
    file.type === "file" ? [{ key: `file:${file.path}`, kind: "file", path: file.path }] : [],
  );

  return [...fileSuggestions, ...skillSuggestions, ...agentSuggestions];
}

function refreshSuggestions(nextTrigger: ComposerTrigger | undefined) {
  trigger = nextTrigger;
  activeSuggestion = 0;
  inlineFiles = [];
  suggestions = filteredSuggestions(nextTrigger);
  inlineSearchError = "";
  inlineSearchBusy = false;
  inlineSearchID++;

  if (inlineSearchTimer) clearTimeout(inlineSearchTimer);

  if (nextTrigger?.kind !== "context") return;

  inlineSearchBusy = true;
  const requestID = inlineSearchID;
  const expectedQuery = nextTrigger.query;

  inlineSearchTimer = setTimeout(() => {
    void app
      .findFiles(app.state.directory, expectedQuery)
      .then((entries) => {
        if (
          requestID !== inlineSearchID ||
          trigger?.kind !== "context" ||
          trigger.query !== expectedQuery
        )
          return;

        inlineFiles = entries;
        suggestions = filteredSuggestions(trigger);
        inlineSearchBusy = false;
      })
      .catch(() => {
        if (requestID === inlineSearchID) {
          inlineSearchError = "Could not find files. Keep typing or use @file.";
          inlineSearchBusy = false;
        }
      });
  }, 160);
}

function handleInput(target: HTMLTextAreaElement) {
  draft = target.value;
  sendError = "";

  if (!shellMode && draft === "!") {
    shellMode = true;
    draft = "";
    closeSuggestions();

    return;
  }

  refreshSuggestions(shellMode ? undefined : composerTrigger(draft, target.selectionStart));
}

function addSkill(skill: Skill.Info, mention?: { start: number; end: number; text: string }) {
  const attachment: SkillAttachment = mention ? { id: skill.id, mention } : { id: skill.id };
  skills = [...skills.filter((item) => item.id !== skill.id), attachment];
}

function addAgent(name: string, mention?: { start: number; end: number; text: string }) {
  const attachment: AgentAttachment = mention ? { name, mention } : { name };
  agents = [...agents.filter((item) => item.name !== name), attachment];
}

async function replaceInput(value: string, caret: number) {
  draft = value;
  closeSuggestions();
  await tick();
  textarea?.focus();
  textarea?.setSelectionRange(caret, caret);
}

async function selectSuggestion(item: Suggestion) {
  const current = trigger;

  if (!current) return;

  if (item.kind === "command") {
    const text = `/${item.name} `;
    await replaceInput(replaceTrigger(draft, current, text), current.start + text.length);

    return;
  }

  if (item.kind === "skill") {
    const text = `@${item.skill.id}`;
    const value = replaceTrigger(draft, current, text);
    addSkill(item.skill, { start: current.start, end: current.start + text.length, text });
    await replaceInput(value, current.start + text.length);

    return;
  }

  if (item.kind === "agent") {
    const text = `@${item.name}`;
    const value = replaceTrigger(draft, current, text);
    addAgent(item.name, { start: current.start, end: current.start + text.length, text });
    await replaceInput(value, current.start + text.length);

    return;
  }

  const text = `@${item.path}`;
  const value = replaceTrigger(draft, current, text);

  const attachment: FileAttachment = {
    uri: fileAttachmentUri(app.state.directory, item.path),
    name: item.path,
    mention: { start: current.start, end: current.start + text.length, text },
  };

  files = [...files.filter((file) => file.uri !== attachment.uri), attachment];
  await replaceInput(value, current.start + text.length);
}

function handleKeydown(event: KeyboardEvent) {
  const composing = event.isComposing || event.keyCode === 229;

  if (composing) return;

  if (suggestionsOpen && event.key === "Escape") {
    event.preventDefault();
    closeSuggestions();

    return;
  }

  if (
    trigger?.kind === "context" &&
    inlineSearchBusy &&
    !suggestions.length &&
    (event.key === "Enter" || event.key === "Tab")
  ) {
    event.preventDefault();

    return;
  }

  if (trigger && suggestions.length) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      activeSuggestion = (activeSuggestion + direction + suggestions.length) % suggestions.length;
      document
        .getElementById(`composer-option-${activeSuggestion}`)
        ?.scrollIntoView({ block: "nearest" });

      return;
    }

    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const selected = suggestions[activeSuggestion];

      if (selected) void selectSuggestion(selected);

      return;
    }
  }

  if (
    event.key === "Enter" &&
    !event.shiftKey &&
    !window.matchMedia("(pointer: coarse)").matches &&
    window.matchMedia("(min-width: 768px)").matches
  ) {
    event.preventDefault();
    void submit();
  }
}

function addManualFile(path: string) {
  if (!paths.includes(path)) paths = [...paths, path];
  pickingFiles = false;
  manualSearchError = "";
}

async function searchManualFiles() {
  const requestID = ++manualSearchID;
  manualSearchBusy = true;
  manualSearchError = "";

  try {
    const entries = await app.findFiles(app.state.directory, manualQuery);

    if (requestID === manualSearchID) manualCandidates = entries;
  } catch {
    if (requestID === manualSearchID) manualSearchError = "Could not find files. Try again.";
  } finally {
    if (requestID === manualSearchID) manualSearchBusy = false;
  }
}

async function attachLocalFiles(selectedFiles: FileList | null) {
  if (!selectedFiles?.length) return;

  const nextFiles = [...localFiles];
  let lastError = "";

  for (const file of Array.from(selectedFiles)) {
    try {
      const attachment = await inlineFileAttachment(file);
      const candidateFiles = [...nextFiles, attachment];
      const context = contextSnapshot(candidateFiles);
      const slash = parseSlashCommand(draft.trim());
      const command = slash && app.state.commands.some((item) => item.name === slash.name);

      const body =
        command && slash
          ? commandInput(slash.name, slash.text, context)
          : promptInput(draft.trim(), context);

      if (!body || serializedRequestBodyBytes(body) > MAX_GATEWAY_BODY_BYTES) {
        lastError =
          "Attachments and message must fit within the 1 MiB request limit. Remove a file or shorten the message.";
        continue;
      }

      nextFiles.push(attachment);
    } catch (error) {
      lastError =
        error instanceof Error
          ? error.message
          : "Could not attach this file. Choose an image or text file.";
    }
  }

  localFiles = nextFiles;
  sendError = lastError;

  if (fileInput) fileInput.value = "";
}

function removeFileAttachment(uri: string) {
  files = files.filter((file) => file.uri !== uri);
}

function removeLocalFile(uri: string) {
  localFiles = localFiles.filter((file) => file.uri !== uri);
  sendError = "";
}

async function submit(event?: SubmitEvent) {
  event?.preventDefault();

  if (disabled || !draft.trim()) return;

  const text = draft.trim();
  const slash = shellMode ? undefined : parseSlashCommand(text);
  const command = slash && app.state.commands.find((item) => item.name === slash.name);

  if (slash && slash.name !== "new" && slash.name !== "compact" && !command) {
    sendError = `/${slash.name} is not available. Choose a listed command or remove the slash.`;

    return;
  }

  if (
    slash &&
    (slash.name === "new" || slash.name === "compact") &&
    (slash.text ||
      paths.length ||
      files.length ||
      localFiles.length ||
      skills.length ||
      agents.length)
  ) {
    sendError = `Use /${slash.name} by itself. Send your message or remove the attached context first.`;

    return;
  }

  if (!shellMode && slash?.name !== "new" && slash?.name !== "compact") {
    const context = contextSnapshot(localFiles, command && slash ? slash.text : text);

    const body =
      command && slash ? commandInput(slash.name, slash.text, context) : promptInput(text, context);

    if (!body || serializedRequestBodyBytes(body) > MAX_GATEWAY_BODY_BYTES) {
      sendError =
        "Attachments and message must fit within the 1 MiB request limit. Remove a file or shorten the message.";

      return;
    }
  }

  if (!shellMode && app.state.session?.revert && !confirmSend) {
    approvedRevision = app.revertRevision;

    return;
  }

  const selectedPaths = [...paths];
  const context = contextSnapshot(localFiles, command && slash ? slash.text : text);
  const wasShellMode = shellMode;

  approvedRevision = undefined;
  sending = true;
  sendError = "";

  try {
    let sent = false;

    if (shellMode) sent = await app.shell(text);
    else if (slash?.name === "new") sent = await app.create();
    else if (slash?.name === "compact") sent = await app.compact();
    else if (slash) sent = await app.runCommand(slash.name, slash.text, selectedPaths, context);
    else sent = await app.send(text, selectedPaths, context);

    if (!sent) {
      sendError = wasShellMode
        ? "Could not run that shell command. Your draft is still here."
        : slash
          ? `Could not run /${slash.name}. Your draft is still here.`
          : "Could not send. Your draft is still here.";

      return;
    }

    draft = "";

    if (!wasShellMode) {
      paths = [];
      skills = [];
      agents = [];
      files = [];
      localFiles = [];
    }

    approvedRevision = undefined;
    shellMode = false;
    closeSuggestions();
  } catch {
    sendError = wasShellMode
      ? "Could not run that shell command. Your draft is still here."
      : slash
        ? `Could not run /${slash.name}. Your draft is still here.`
        : "Could not send. Your draft is still here.";
  } finally {
    sending = false;
  }
}

function interrupt() {
  void app.interrupt();
}

function pickFiles() {
  pickingFiles = !pickingFiles;
  pickingSkills = false;
  closeSuggestions();

  if (pickingFiles) void searchManualFiles();
}

function pickSkills() {
  pickingSkills = !pickingSkills;
  pickingFiles = false;
  closeSuggestions();
}

function toggleShell() {
  shellMode = !shellMode;
  approvedRevision = undefined;
  closeSuggestions();
}

onDestroy(() => {
  if (inlineSearchTimer) clearTimeout(inlineSearchTimer);
  inlineSearchID++;
  manualSearchID++;
});
</script>

<form
  onsubmit={submit}
  class="flex min-w-0 flex-col gap-3"
  style="padding-bottom: env(safe-area-inset-bottom)"
>
  {#if app.state.session?.revert && !shellMode}
    <p class="text-sm text-muted-foreground">
      Sending commits the staged rewind and permanently removes later messages.
    </p>
  {/if}
  {#if confirmSend && app.state.session?.revert}
    <div class="grid gap-2 rounded-lg border p-3" role="alert">
      <p class="text-sm">Confirm sending and permanently removing later messages?</p>
      <Button
        type="button"
        variant="outline"
        class="w-fit"
        onclick={() => {
          approvedRevision = undefined;
        }}>Cancel</Button
      >
    </div>
  {/if}

  {#if skills.length || agents.length || files.length || localFiles.length || paths.length}
    <ul aria-label="Attached context" class="flex flex-wrap gap-2">
      {#each skills as item (item.id)}
        {@const skill = availableSkills.find((candidate) => candidate.id === item.id)}
        <li class="min-w-0 max-w-full">
          <ContextChip
            label={`@${item.id}`}
            remove={() => {
              skills = skills.filter((candidate) => candidate.id !== item.id);
            }}
          />
          {#if skill}<span class="sr-only">{skill.name}</span>{/if}
        </li>
      {/each}
      {#each agents as item (item.name)}
        <li class="min-w-0 max-w-full">
          <ContextChip
            label={`@${item.name}`}
            remove={() => {
              agents = agents.filter((candidate) => candidate.name !== item.name);
            }}
          />
        </li>
      {/each}
      {#each files as item (item.uri)}
        <li class="min-w-0 max-w-full">
          <ContextChip
            label={`@${item.name ?? item.uri}`}
            removeLabel={item.name ?? item.uri}
            remove={() => {
              removeFileAttachment(item.uri);
            }}
          />
        </li>
      {/each}
      {#each localFiles as item (item.uri)}
        <li class="min-w-0 max-w-full">
          <ContextChip
            label={item.name ?? "Attached file"}
            removeLabel={item.name ?? "attached file"}
            remove={() => {
              removeLocalFile(item.uri);
            }}
          />
        </li>
      {/each}
      {#each paths as path (path)}
        <li class="min-w-0 max-w-full">
          <ContextChip
            label={`@${path}`}
            removeLabel={path}
            remove={() => {
              paths = paths.filter((item) => item !== path);
            }}
          />
        </li>
      {/each}
    </ul>
  {/if}

  <div class="relative">
    {#if trigger && suggestionsOpen}
      <ul
        id="composer-suggestions"
        role="listbox"
        popover="manual"
        {@attach positionSuggestions}
        aria-label={trigger.kind === "command" ? "Slash commands" : "Context suggestions"}
        aria-busy={trigger.kind === "context" && inlineSearchBusy}
        class="fixed m-0 max-h-64 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      >
        {#each suggestions as item, index (item.key)}
          <li>
            <button
              id={`composer-option-${index}`}
              type="button"
              role="option"
              aria-selected={index === activeSuggestion}
              class={[
                "flex min-h-12 w-full items-start justify-between gap-3 rounded-md px-3 py-2 text-left text-sm",
                {
                  "bg-accent text-accent-foreground": index === activeSuggestion,
                  "hover:bg-muted": index !== activeSuggestion,
                },
              ]}
              onpointerdown={(event) => event.preventDefault()}
              onclick={() => {
                void selectSuggestion(item);
              }}
            >
              <span class="min-w-0 truncate font-medium">
                {item.kind === "command"
                  ? `/${item.name}`
                  : item.kind === "skill"
                    ? `@${item.skill.id}`
                    : item.kind === "agent"
                      ? `@${item.name}`
                      : `@${item.path}`}
              </span>
              <span class="max-w-1/2 truncate text-xs text-muted-foreground">
                {item.kind === "command"
                  ? (item.description ?? "Command")
                  : item.kind === "skill"
                    ? (item.skill.description ?? "Skill")
                    : item.kind === "agent"
                      ? "Agent"
                      : "File"}
              </span>
            </button>
          </li>
        {/each}
        {#if trigger.kind === "context"}
          {#if inlineSearchBusy || inlineSearchError || !suggestions.length}
            <li role="presentation">
              <p role="status" class="px-3 py-2 text-sm text-muted-foreground">
                {inlineSearchBusy
                  ? "Finding files…"
                  : inlineSearchError || "No matching files, skills or agents."}
              </p>
            </li>
          {/if}
        {/if}
      </ul>
    {/if}

    <Field.Field data-invalid={!!sendError}>
      <Field.Label for="message" class="sr-only">Message</Field.Label>
      <InputGroup.Root class="flex flex-col items-stretch rounded-2xl">
        <InputGroup.Textarea
          bind:ref={textarea}
          bind:value={draft}
          id="message"
          rows={2}
          class="min-h-20 max-h-48 resize-none px-4 py-3"
          {disabled}
          placeholder={shellMode
            ? "Run a shell command in the Sandbox…"
            : "What should we work on?"}
          aria-invalid={!!sendError}
          onblur={() => {
            closeSuggestions();
          }}
          aria-autocomplete="list"
          aria-controls={suggestionsOpen ? "composer-suggestions" : undefined}
          aria-expanded={suggestionsOpen}
          aria-activedescendant={trigger && suggestions.length
            ? `composer-option-${activeSuggestion}`
            : undefined}
          oninput={(event) => handleInput(event.currentTarget)}
          onkeydown={handleKeydown}
        />
        <InputGroup.Addon
          align="block-end"
          class="flex flex-wrap items-center justify-between gap-2 px-2 pb-2"
        >
          <div class="flex min-w-0 flex-1 items-center gap-1">
            <SessionSelections {app} />
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Add context"
                    {disabled}
                  >
                    <Plus />
                  </Button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content side="top" align="start" class="min-w-56">
                <DropdownMenu.Group>
                  <DropdownMenu.Label>Context</DropdownMenu.Label>
                  <DropdownMenu.Item
                    disabled={disabled || shellMode}
                    onSelect={() => {
                      fileInput?.click();
                    }}
                  >
                    <Paperclip /> Attach images or text files
                  </DropdownMenu.Item>
                  <DropdownMenu.Item disabled={disabled || shellMode} onSelect={pickFiles}
                    ><AtSign /> @file</DropdownMenu.Item
                  >
                  <DropdownMenu.Item disabled={disabled || shellMode} onSelect={pickSkills}
                    ><Sparkles /> Skills</DropdownMenu.Item
                  >
                </DropdownMenu.Group>
                <DropdownMenu.Separator />
                <DropdownMenu.Group>
                  <DropdownMenu.Item {disabled} onSelect={toggleShell}>
                    <Terminal />
                    {shellMode ? "Switch to chat" : "Run shell command"}
                  </DropdownMenu.Item>
                </DropdownMenu.Group>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            {#if shellMode}<Button
                type="button"
                variant="secondary"
                size="sm"
                onclick={toggleShell}
                aria-label="Switch to chat"
              >
                <Terminal data-icon="inline-start" /> Shell <X data-icon="inline-end" />
              </Button>{/if}
            {#if app.state.running}<Button
                type="button"
                variant="outline"
                size="icon"
                onclick={interrupt}
                {disabled}
                aria-label="Interrupt"><Square /></Button
              >{/if}
            <Button type="submit" size="icon-lg" disabled={disabled || !draft.trim()}>
              {#if shellMode}<Terminal />{:else}<ArrowUp />{/if}
              <span class="sr-only"
                >{sending
                  ? shellMode
                    ? "Running…"
                    : "Sending…"
                  : shellMode
                    ? "Run"
                    : confirmSend && app.state.session?.revert
                      ? "Confirm send"
                      : "Send"}</span
              >
            </Button>
          </div>
        </InputGroup.Addon>
      </InputGroup.Root>
    </Field.Field>
  </div>

  {#if sendError}<Alert.Root variant="destructive"
      ><Alert.Description>{sendError}</Alert.Description></Alert.Root
    >{/if}

  {#if pickingFiles}
    <section aria-label="Find a file" class="grid gap-2 rounded-lg border p-3">
      <Field.Field>
        <Field.Label for="file-search">Find a file</Field.Label>
        <InputGroup.Root>
          <InputGroup.Input
            id="file-search"
            bind:value={manualQuery}
            onkeydown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void searchManualFiles();
              }
            }}
          />
          <InputGroup.Addon align="inline-end">
            <InputGroup.Button
              type="button"
              variant="outline"
              disabled={manualSearchBusy}
              onclick={() => {
                void searchManualFiles();
              }}>{manualSearchBusy ? "Searching…" : "Search"}</InputGroup.Button
            >
          </InputGroup.Addon>
        </InputGroup.Root>
      </Field.Field>
      {#if manualSearchError}<p role="alert" class="text-sm text-destructive">
          {manualSearchError}
        </p>{/if}
      <ul aria-label="Files" class="max-h-44 overflow-auto">
        {#each manualCandidates as file (file.path)}
          {#if file.type === "file"}
            <li>
              <button
                type="button"
                class="min-h-12 w-full break-all rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
                onclick={() => addManualFile(file.path)}>@{file.path}</button
              >
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if pickingSkills}
    <section
      aria-label="Choose skills"
      class="grid max-h-48 gap-1 overflow-auto rounded-lg border p-2"
    >
      {#if availableSkills.length}
        {#each availableSkills as skill (skill.id)}
          <button
            type="button"
            class="flex min-h-12 items-start justify-between gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
            aria-pressed={skills.some((item) => item.id === skill.id)}
            onclick={() => {
              if (skills.some((item) => item.id === skill.id))
                skills = skills.filter((item) => item.id !== skill.id);
              else addSkill(skill);
            }}
          >
            <span class="font-medium">{skill.name}</span>
            <span class="text-xs text-muted-foreground">{skill.description ?? skill.id}</span>
          </button>
        {/each}
      {:else}
        <p class="p-2 text-sm text-muted-foreground">No skills are available in this Project.</p>
      {/if}
    </section>
  {/if}

  <input
    {@attach registerFileInput}
    class="sr-only"
    type="file"
    multiple
    accept="image/*,text/*,.csv,.css,.html,.js,.jsx,.json,.md,.mdx,.py,.sh,.sql,.toml,.ts,.tsx,.txt,.xml,.yaml,.yml"
    aria-label="Attach images or text files"
    disabled={disabled || shellMode}
    onchange={(event) => {
      void attachLocalFiles(event.currentTarget.files);
    }}
  />
  <p class="hidden text-right text-xs text-muted-foreground md:block">
    Enter to {shellMode ? "run" : "send"} · Shift+Enter for a new line
  </p>
</form>
