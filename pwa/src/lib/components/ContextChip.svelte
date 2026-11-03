<script lang="ts">
import X from "@lucide/svelte/icons/x";
import { Badge } from "./ui/badge/index.js";
import { Button } from "./ui/button/index.js";

let {
  label,
  removeLabel = label,
  remove,
}: { label: string; removeLabel?: string; remove: () => void } = $props();
</script>

<Badge variant="secondary" class="h-auto max-w-full gap-1 py-0 pr-0">
  <span class="min-w-0 truncate">{label}</span>
  <Button
    type="button"
    variant="ghost"
    size="icon-xs"
    aria-label={`Remove ${removeLabel}`}
    onclick={remove}
  >
    <X />
  </Button>
</Badge>
