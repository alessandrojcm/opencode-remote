<script lang="ts">
import { Button } from "#lib/components/ui/button/index.js";

let { disabled = false }: { disabled?: boolean } = $props();
let count = $state(0);
</script>

<Button
  {disabled}
  onclick={() => {
    count += 1;
  }}>Increment</Button
>
<output aria-label="Count">{count}</output>
