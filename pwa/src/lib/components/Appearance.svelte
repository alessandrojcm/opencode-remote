<script lang="ts">
import { onMount } from "svelte";
import { Moon, Sun } from "@lucide/svelte";
import { Button } from "./ui/button/index.js";

type Theme = "light" | "dark";

let theme = $state<Theme>("light");

function applyTheme(next: Theme) {
  theme = next;
  document.documentElement.classList.toggle("dark", next === "dark");

  try {
    localStorage.setItem("remote-opencode:appearance", next);
  } catch {
    // The theme remains usable for this page when browser storage is unavailable.
  }
}

onMount(() => {
  let stored: string | null = null;

  try {
    stored = localStorage.getItem("remote-opencode:appearance");
  } catch {
    // Use the system preference if browser storage is unavailable.
  }

  const preferred = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  applyTheme(stored === "light" || stored === "dark" ? stored : preferred);
});
</script>

<Button
  variant="ghost"
  size="icon"
  aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} appearance`}
  title={`Switch to ${theme === "dark" ? "light" : "dark"} appearance`}
  onclick={() => {
    applyTheme(theme === "dark" ? "light" : "dark");
  }}
>
  {#if theme === "dark"}
    <Sun aria-hidden="true" />
  {:else}
    <Moon aria-hidden="true" />
  {/if}
</Button>
