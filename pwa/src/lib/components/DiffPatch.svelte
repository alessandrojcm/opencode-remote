<script lang="ts">
let { patch, label = "Code diff" }: { patch: string; label?: string } = $props();
let plainText = $state(false);

function renderDiff(source: string) {
  return (target: HTMLDivElement) => {
    let active = true;
    let renderers: Array<{ cleanUp: () => void }> = [];

    if (!source.trim()) {
      plainText = true;

      return;
    }

    plainText = false;

    void (async () => {
      try {
        const { FileDiff, parsePatchFiles } = await import("@pierre/diffs");

        if (!active) return;

        const patches = parsePatchFiles(source, "transcript", true);
        const files = patches.flatMap((parsed) => parsed.files);

        if (files.length === 0) throw new Error("No supported file diff was found");

        for (const fileDiff of files) {
          const fileHost = document.createElement("div");
          fileHost.className = "min-w-0 max-w-full";
          target.append(fileHost);

          const renderer = new FileDiff({
            diffStyle: "unified",
            theme: { light: "github-light", dark: "github-dark" },
            themeType: "system",
            overflow: "scroll",
            disableErrorHandling: true,
          });

          renderers.push(renderer);
          renderer.render({ fileDiff, fileContainer: fileHost });
        }
      } catch {
        if (active) {
          for (const renderer of renderers) renderer.cleanUp();
          renderers = [];
          target.replaceChildren();
          plainText = true;
        }
      }
    })();

    return () => {
      active = false;

      for (const renderer of renderers) renderer.cleanUp();
      renderers = [];
      target.replaceChildren();
    };
  };
}
</script>

<section aria-label={label} class="min-w-0 max-w-full overflow-hidden rounded-lg border">
  <div
    {@attach renderDiff(patch)}
    class="min-w-0 max-w-full overflow-x-auto overscroll-x-contain"
    hidden={plainText}
  ></div>
  {#if plainText}
    <pre
      class="max-h-96 max-w-full overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed">{patch}</pre>
  {/if}
</section>
