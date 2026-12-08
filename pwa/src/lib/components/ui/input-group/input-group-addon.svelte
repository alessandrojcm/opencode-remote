<script lang="ts">
import {
  inputGroupAddonVariants,
  type InputGroupAddonAlign,
} from "./input-group-addon-variants.js";
import { cn, type WithElementRef } from "#lib/utils.js";
import type { HTMLAttributes } from "svelte/elements";

let {
  ref = $bindable(null),
  class: className,
  children,
  align = "inline-start",
  ...restProps
}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
  align?: InputGroupAddonAlign;
} = $props();
</script>

<div
  bind:this={ref}
  role="group"
  data-slot="input-group-addon"
  data-align={align}
  class={cn(inputGroupAddonVariants({ align }), className)}
  onclick={(e) => {
    if (e.target instanceof Element && e.target.closest("button")) {
      return;
    }
    e.currentTarget.parentElement?.querySelector("input")?.focus();
  }}
  {...restProps}
>
  {@render children?.()}
</div>
