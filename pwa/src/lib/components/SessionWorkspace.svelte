<script lang="ts">
import { onMount } from "svelte";
import {
  ArrowUpRight,
  Circle,
  Menu,
  MessageSquareText,
  PanelRight,
  Plus,
  SquareTerminal,
} from "@lucide/svelte";
import type { SessionController } from "../session/controller.svelte.js";
import type { Destination } from "../session/live.js";
import type { Pty } from "@opencode/client/effect";
import { clientVersion } from "../session/version.js";
import { fitChatViewport } from "../session/viewport.js";
import * as Sheet from "./ui/sheet/index.js";
import * as MessageScroller from "./ui/message-scroller/index.js";
import * as Alert from "./ui/alert/index.js";
import { Skeleton } from "./ui/skeleton/index.js";
import { Button } from "./ui/button/index.js";
import Transcript from "./Transcript.svelte";
import Approvals from "./Approvals.svelte";
import Composer from "./Composer.svelte";
import SessionTools from "./SessionTools.svelte";
import SessionNavigation from "./SessionNavigation.svelte";
import Appearance from "./Appearance.svelte";
import SandboxTerminal from "./SandboxTerminal.svelte";
import TerminalPicker from "./TerminalPicker.svelte";

let { app, destination }: { app: SessionController; destination: Destination } = $props();
let showTerminal = $state(false);
let selectedTerminal = $state<Pty.ID>();
let terminalError = $state(false);
let sessionsOpen = $state(false);
let toolsOpen = $state(false);
let terminalOpen = $state(false);

onMount(() => app.mount(destination));

const disabled = $derived(app.state.pending || app.state.connection !== "live");

const status = $derived(
  app.state.permissions.length || app.state.forms.length
    ? "Waiting for you"
    : app.state.running
      ? "Running"
      : "Idle",
);

const projectName = $derived(
  app.state.projects.find((project) => project.canonical === app.state.directory)?.name ??
    app.state.directory.split(/[\\/]/).filter(Boolean).at(-1) ??
    "Choose a Project",
);
</script>

<main
  {@attach fitChatViewport}
  id="content"
  class="workspace-shell"
  style="height: var(--chat-height, 100dvh); padding-top: env(safe-area-inset-top)"
>
  {#if app.state.connection !== "signed-out"}
    <aside class="workspace-sidebar" aria-label="Workspace navigation">
      <div class="workspace-brand">
        <div class="workspace-brand-mark" aria-hidden="true">R</div>
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold">Remote OpenCode</p>
          <p class="mt-0.5 text-xs text-muted-foreground">
            {app.state.connection === "live" ? "Connected to Brain" : "Remote workspace"}
          </p>
        </div>
      </div>
      <SessionNavigation {app} />
      <div class="workspace-sidebar-footer">
        <a
          class="min-h-11 inline-flex items-center gap-2 px-2 text-sm text-muted-foreground hover:text-foreground"
          href="/cdn-cgi/access/logout"
        >
          Sign out <ArrowUpRight class="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </aside>
  {/if}

  <section class="workspace-main" aria-label="Session workspace">
    <header class="workspace-header">
      <div class="flex min-w-0 items-center gap-2 lg:hidden">
        {#if app.state.connection !== "signed-out"}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Sessions"
            title="Open Sessions navigation"
            onclick={() => {
              sessionsOpen = true;
            }}><Menu aria-hidden="true" /></Button
          >
        {/if}
        <div class="min-w-0">
          <p class="truncate text-xs text-muted-foreground">{projectName}</p>
          <h1 class="truncate text-base font-semibold">
            {app.state.session?.title?.trim() || "New conversation"}
          </h1>
        </div>
      </div>
      <div class="hidden min-w-0 items-center gap-3 lg:flex">
        <div class="min-w-0">
          <p class="truncate text-xs text-muted-foreground">{projectName}</p>
          <h1 class="truncate text-base font-semibold">
            {app.state.session?.title?.trim() || "New conversation"}
          </h1>
        </div>
        {#if app.state.session}
          <a
            class="workspace-session-link hidden shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground xl:inline-flex"
            href={app.href}
          >
            Session link <ArrowUpRight class="size-3.5" aria-hidden="true" />
          </a>
        {/if}
      </div>

      <div class="flex shrink-0 items-center gap-1 sm:gap-2">
        {#if app.state.session}
          <span
            role="status"
            aria-label="Session state"
            class={[
              "workspace-status",
              {
                "workspace-status-waiting": status === "Waiting for you",
                "workspace-status-running": status === "Running",
              },
            ]}
          >
            <Circle class="size-2 fill-current" aria-hidden="true" />
            <span class="hidden sm:inline">{status}</span>
            <span class="sm:hidden">{status === "Waiting for you" ? "Waiting" : status}</span>
          </span>
          <Button
            variant="outline"
            class="hidden min-h-10 gap-2 sm:inline-flex"
            {disabled}
            onclick={() => {
              void app.create();
            }}><Plus class="size-4" aria-hidden="true" />New Session</Button
          >
        {/if}
        {#if app.state.session}
          <Button
            variant="ghost"
            size="icon"
            class="sm:hidden"
            aria-label="New Session"
            {disabled}
            onclick={() => {
              void app.create();
            }}><Plus aria-hidden="true" /></Button
          >
        {/if}
        <Appearance />
        {#if app.state.connection !== "signed-out"}
          <a
            class="hidden text-sm text-muted-foreground hover:text-foreground sm:inline-flex lg:hidden"
            href="/cdn-cgi/access/logout"
          >
            Sign out
          </a>
        {/if}
      </div>
    </header>

    {#if app.state.connection === "signed-out"}
      <section aria-label="Sign in" class="signin-panel">
        <div class="signin-icon" aria-hidden="true">R</div>
        <h2 class="text-xl font-semibold">Sign in to your Brain</h2>
        <p class="max-w-sm text-sm leading-relaxed text-muted-foreground">
          Signed out. Your agent Session has not been interrupted.
        </p>
        <Button href={app.signInHref}>Sign in</Button>
      </section>
    {:else}
      {#if app.state.version && app.state.version !== clientVersion}
        <Alert.Root class="workspace-notice workspace-notice-warning">
          <p>
            Version mismatch: this app uses {clientVersion}; the Brain uses {app.state.version}.
            Update the app and Brain together.
          </p>
        </Alert.Root>
      {/if}
      {#if app.state.waking}
        <p role="status" class="workspace-notice">Waking Brain…</p>
      {/if}
      {#if app.state.connection === "reconnecting"}
        <p role="status" class="workspace-notice">Reconnecting. The Brain may still be working.</p>
      {/if}
      {#if app.state.error}
        <Alert.Root variant="destructive" class="workspace-notice workspace-notice-error">
          <Alert.Description>{app.state.error}</Alert.Description>
          <Button
            variant="outline"
            onclick={() => {
              void app.refresh();
            }}>Try again</Button
          >
        </Alert.Root>
      {/if}
      {#if app.state.connection === "loading"}
        <div aria-label="Loading Session" class="grid gap-4 p-6">
          <Skeleton class="h-16" />
          <Skeleton class="h-24" />
        </div>
      {/if}

      <Sheet.Root bind:open={sessionsOpen}>
        <Sheet.Content
          side="left"
          class="data-[side=left]:w-[min(21rem,calc(100vw-2rem))] data-[side=left]:sm:max-w-sm"
        >
          <Sheet.Header>
            <Sheet.Title>Sessions</Sheet.Title>
            <Sheet.Description>Continue a conversation in a Working copy.</Sheet.Description>
          </Sheet.Header>
          <div class="min-h-0 flex-1 overflow-y-auto p-4">
            <SessionNavigation
              {app}
              close={() => {
                sessionsOpen = false;
              }}
            />
            <a
              class="mt-4 inline-flex min-h-11 items-center text-sm text-muted-foreground underline hover:text-foreground"
              href="/cdn-cgi/access/logout">Sign out</a
            >
          </div>
        </Sheet.Content>
      </Sheet.Root>

      {#if app.state.session}
        <div class="workspace-session-toolbar">
          <Button
            variant="ghost"
            class="min-h-10 gap-2"
            aria-expanded={toolsOpen}
            onclick={() => {
              toolsOpen = true;
            }}><PanelRight class="size-4" aria-hidden="true" />Files & changes</Button
          >
          <Button
            variant={terminalOpen ? "secondary" : "ghost"}
            class="min-h-10 gap-2"
            aria-expanded={terminalOpen}
            onclick={() => {
              terminalOpen = !terminalOpen;
            }}><SquareTerminal class="size-4" aria-hidden="true" />Terminal</Button
          >
          <span
            class="ml-auto hidden truncate text-xs text-muted-foreground md:inline"
            title={app.state.directory}
          >
            {app.state.directory}
          </span>
        </div>

        <Sheet.Root bind:open={toolsOpen}>
          <Sheet.Content
            side="right"
            class="data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
          >
            <Sheet.Header>
              <Sheet.Title>Files & changes</Sheet.Title>
              <Sheet.Description>
                Inspect this Working copy and the changes made in this Session.
              </Sheet.Description>
            </Sheet.Header>
            <div class="min-h-0 overflow-y-auto px-3 pb-4">
              {#key `${app.state.directory}:${app.state.session.id}`}
                <SessionTools
                  {app}
                  directory={app.state.directory}
                  sessionID={app.state.session.id}
                />
              {/key}
            </div>
          </Sheet.Content>
        </Sheet.Root>

        {#if terminalOpen}
          <section aria-label="Terminal panel" class="workspace-terminal-panel">
            {#if terminalError}
              <p role="alert" class="workspace-notice workspace-notice-error">
                Could not remove a Sandbox terminal after leaving it. Reopen the Working copy and
                check its terminal processes.
              </p>
            {/if}
            {#key app.state.directory}
              {#if showTerminal}
                <SandboxTerminal
                  {app}
                  directory={app.state.directory}
                  existing={selectedTerminal}
                  cleanupError={() => {
                    terminalError = true;
                  }}
                  close={() => {
                    showTerminal = false;
                  }}
                />
              {:else}
                <TerminalPicker
                  {app}
                  directory={app.state.directory}
                  {disabled}
                  open={(id) => {
                    selectedTerminal = id;
                    showTerminal = true;
                  }}
                />
              {/if}
            {/key}
          </section>
        {/if}

        <div class="workspace-conversation">
          <MessageScroller.Provider autoScroll defaultScrollPosition="last-anchor">
            <div class="workspace-transcript">
              <MessageScroller.Root>
                <MessageScroller.Viewport aria-label="Conversation scroll area">
                  <MessageScroller.Content
                    class="mx-auto w-full max-w-4xl gap-4 px-1 py-4"
                    aria-live="off"
                  >
                    <Transcript {app} scroll />
                  </MessageScroller.Content>
                </MessageScroller.Viewport>
                <MessageScroller.Button aria-label="Jump to latest" size="lg">
                  Jump to latest
                </MessageScroller.Button>
              </MessageScroller.Root>
            </div>
          </MessageScroller.Provider>
          <footer class="workspace-composer">
            <Approvals {app} />
            {#key app.state.session.id}<Composer {app} />{/key}
          </footer>
        </div>
      {:else if app.state.connection === "live"}
        <section class="workspace-empty-state">
          <div class="workspace-empty-mark" aria-hidden="true">
            <MessageSquareText class="size-6" />
          </div>
          <h2 class="text-xl font-semibold">
            {app.state.directory
              ? "Start a conversation"
              : app.state.projects.length
                ? "Choose a Working copy"
                : "No Working copies available"}
          </h2>
          <p class="max-w-md text-sm leading-relaxed text-muted-foreground">
            {app.state.directory
              ? "Create a Session to work with the agent in this Project."
              : app.state.projects.length
                ? "Choose a provisioned Working copy from the Sessions panel to see its conversations."
                : "Provision a Project on the Brain before opening its Sessions. Project creation arrives in a later release."}
          </p>
          {#if app.state.directory}
            <Button
              {disabled}
              class="mt-1 gap-2"
              onclick={() => {
                void app.create();
              }}><Plus class="size-4" aria-hidden="true" />New Session</Button
            >
          {:else if app.state.projects.length}
            <Button
              onclick={() => {
                sessionsOpen = true;
              }}>Choose a Working copy</Button
            >
          {/if}
        </section>
      {/if}
    {/if}
  </section>
</main>
