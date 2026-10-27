<script lang="ts">
import { onMount } from "svelte";
import type { SessionController } from "../session/controller.svelte.js";
import type { Destination } from "../session/live.js";
import { Button } from "./ui/button/index.js";
import Transcript from "./Transcript.svelte";
import Approvals from "./Approvals.svelte";
import Composer from "./Composer.svelte";
import SessionTools from "./SessionTools.svelte";
import SandboxTerminal from "./SandboxTerminal.svelte";
import TerminalPicker from "./TerminalPicker.svelte";
import type { Pty } from "@opencode/client/effect";
import { modelKey, modelOptions } from "../session/models.js";
import { clientVersion } from "../session/version.js";

let { app, destination }: { app: SessionController; destination: Destination } = $props();
let showTerminal = $state(false);
let selectedTerminal = $state<Pty.ID>();
let terminalError = $state(false);

onMount(() => app.mount(destination));

const disabled = $derived(app.state.pending || app.state.connection !== "live");
const choices = $derived(modelOptions(app.state.models));

const status = $derived(
  app.state.permissions.length || app.state.forms.length
    ? "Waiting for you"
    : app.state.running
      ? "Running"
      : "Idle",
);
</script>

<main id="content" class="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-6 p-4">
  <header class="flex items-start justify-between gap-4">
    <div>
      <a class="text-sm text-muted-foreground hover:text-foreground" href="/">Remote OpenCode</a>
      <h1 class="text-xl font-semibold">{app.state.session?.title ?? "Your Sessions"}</h1>
    </div>
    {#if app.state.connection !== "signed-out"}<a
        class="text-sm underline"
        href="/cdn-cgi/access/logout">Sign out</a
      >{/if}
  </header>
  {#if app.state.connection === "signed-out"}
    <section aria-label="Sign in" class="my-auto space-y-4 rounded-lg border p-6">
      <h2 class="text-xl font-semibold">Sign in to your Brain</h2>
      <p>Signed out. Your agent Session has not been interrupted.</p>
      <Button href={app.signInHref}>Sign in</Button>
    </section>
  {:else}
    {#if app.state.version && app.state.version !== clientVersion}<p
        role="alert"
        class="rounded-lg border p-3 text-sm"
      >
        Version mismatch: this app uses {clientVersion}; the Brain uses {app.state.version}. Update
        the app and Brain together.
      </p>{/if}
    {#if app.state.waking}<p role="status" class="text-sm">Waking Brain…</p>{/if}
    {#if app.state.connection === "reconnecting"}<p role="status" class="text-sm">
        Reconnecting. The Brain may still be working.
      </p>{/if}
    {#if app.state.error}<div role="alert" class="space-y-3 rounded-lg border p-4">
        <p>{app.state.error}</p>
        <Button
          variant="outline"
          onclick={() => {
            void app.refresh();
          }}>Try again</Button
        >
      </div>{/if}
    {#if app.state.connection === "loading"}<div aria-label="Loading Session" class="space-y-4">
        <div class="h-16 rounded-lg bg-muted"></div>
        <div class="h-24 rounded-lg bg-muted"></div>
      </div>{/if}
    {#if app.state.projects.length}
      <nav aria-label="Project and Session" class="grid gap-3 rounded-xl border p-4 sm:grid-cols-2">
        <label class="space-y-2 text-sm font-semibold"
          >Project<select
            class="control"
            value={app.state.directory}
            disabled={app.state.pending}
            onchange={(event) => {
              void app.open({ directory: event.currentTarget.value });
            }}
            ><option value="" disabled>Choose a Project</option
            >{#each app.state.projects as project (project.id)}<option value={project.canonical}
                >{project.name ?? project.canonical}</option
              >{/each}</select
          ></label
        >
        <label class="space-y-2 text-sm font-semibold"
          >Session<select
            class="control"
            value={app.state.session?.id ?? ""}
            disabled={app.state.pending}
            onchange={(event) => {
              void app.open({
                directory: app.state.directory,
                sessionID: event.currentTarget.value,
              });
            }}
            ><option value="" disabled>Choose a Session</option
            >{#each app.state.sessions as session (session.id)}<option value={session.id}
                >{session.title ?? session.id}</option
              >{/each}</select
          ></label
        >
        <div class="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button
            variant="outline"
            {disabled}
            onclick={() => {
              void app.create();
            }}>New Session</Button
          >{#if app.state.session}<a class="text-sm underline" href={app.href}>Session link</a>
            <p
              role="status"
              aria-label="Session state"
              class="ml-auto text-sm text-muted-foreground"
            >
              {status}
            </p>{/if}
        </div>
      </nav>
    {/if}
    {#if app.state.session}
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label class="space-y-2 text-sm font-semibold"
          >Agent<select
            class="control"
            {disabled}
            value={app.state.session.agent ?? ""}
            onchange={(event) => {
              void app.selectAgent(event.currentTarget.value);
            }}
            ><option value="" disabled>Default agent</option
            >{#each app.state.agents as agent (agent.id)}{#if !agent.hidden && agent.mode !== "subagent"}<option
                  value={agent.id}>{agent.name}</option
                >{/if}{/each}</select
          ></label
        >
        <label class="min-w-0 space-y-2 text-sm font-semibold"
          >Model<select
            class="control"
            {disabled}
            value={modelKey(app.state.session.model)}
            onchange={(event) => {
              void app.selectModel(event.currentTarget.value);
            }}
            ><option value="" disabled>Default model</option
            >{#each choices as choice (choice.key)}<option value={choice.key}>{choice.label}</option
              >{/each}</select
          ></label
        >
      </div>
      {#key `${app.state.directory}:${app.state.session.id}`}<SessionTools
          {app}
          directory={app.state.directory}
          sessionID={app.state.session.id}
        />{/key}
      {#if terminalError}<p role="alert">
          Could not remove a Sandbox terminal after leaving it. Reopen the Project and check its
          terminal processes.
        </p>{/if}
      {#key app.state.directory}
        {#if showTerminal}<SandboxTerminal
            {app}
            directory={app.state.directory}
            existing={selectedTerminal}
            cleanupError={() => {
              terminalError = true;
            }}
            close={() => {
              showTerminal = false;
            }}
          />{:else}<TerminalPicker
            {app}
            directory={app.state.directory}
            {disabled}
            open={(id) => {
              selectedTerminal = id;
              showTerminal = true;
            }}
          />{/if}
      {/key}
      {#key `${app.state.directory}:${app.state.session.id}`}<Transcript {app} />{/key}
      <Approvals {app} />
      {#key app.state.session.id}<Composer {app} />{/key}
    {:else if app.state.connection === "live"}
      <section class="my-auto space-y-3 py-8">
        <h2 class="text-lg font-semibold">
          {app.state.directory
            ? "Create your first Session"
            : app.state.projects.length
              ? "Choose a Project"
              : "No Project fixtures are available"}
        </h2>
        <p class="text-muted-foreground">
          {app.state.directory
            ? "Start a Session to work with the agent in this Project."
            : app.state.projects.length
              ? "Select a provisioned Project above to open its Sessions."
              : "Provision a Project on the Brain before opening a Session. Project creation arrives in a later release."}
        </p>
      </section>
    {/if}
  {/if}
</main>
