<script lang="ts">
import { onMount } from "svelte";
import { replaceState } from "$app/navigation";
import SessionWorkspace from "../lib/components/SessionWorkspace.svelte";
import {
  createSessionController,
  type SessionController,
} from "../lib/session/controller.svelte.js";
import { destinationFromUrl } from "../lib/session/navigation.js";
import type { Destination } from "../lib/session/live.js";

let app = $state.raw<SessionController>();
let destination = $state.raw<Destination>({ directory: "" });

$effect(() => {
  if (app?.state.connection === "live" && app.state.session) replaceState(app.href, {});
});

onMount(() => {
  destination = destinationFromUrl(new URL(window.location.href));
  const controller = createSessionController(window.location.origin);
  app = controller;

  return () => {
    void controller.dispose();
  };
});
</script>

<svelte:head><title>Remote OpenCode · Sessions</title></svelte:head>
<a href="#content" class="sr-only focus:not-sr-only">Skip to Session</a>
{#if app}<SessionWorkspace {app} {destination} />{:else}<main id="content" class="p-4">
    <h1>Remote OpenCode</h1>
    <p>Opening your Sessions…</p>
  </main>{/if}
