import { WTerm, type SearchState } from "@wterm/dom";
import { GhosttyCore } from "@wterm/ghostty";
import "@wterm/dom/css";

export type TerminalSearchState = Pick<
  SearchState,
  "count" | "activeIndex" | "searching" | "limited"
>;

export interface TerminalRenderer {
  readonly rows: number;
  readonly cols: number;
  write: (text: string) => void;
  focus: () => void;
  search: (query: string) => void;
  findNext: () => boolean;
  findPrevious: () => boolean;
  clearSearch: () => void;
  destroy: () => void;
}

export interface TerminalRendererOptions {
  readonly onData: (data: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
  readonly onSearchChange: (state: TerminalSearchState) => void;
  readonly signal?: AbortSignal;
}

const lightPalette = [
  0x18181b, 0xb91c1c, 0x15803d, 0xa16207, 0x1d4ed8, 0x7e22ce, 0x0e7490, 0xe4e4e7, 0x52525b,
  0xdc2626, 0x16a34a, 0xca8a04, 0x2563eb, 0x9333ea, 0x0891b2, 0xfafafa,
];

const darkPalette = [
  0x09090b, 0xf87171, 0x4ade80, 0xfacc15, 0x60a5fa, 0xc084fc, 0x22d3ee, 0xd4d4d8, 0x71717a,
  0xef4444, 0x22c55e, 0xeab308, 0x3b82f6, 0xa855f7, 0x06b6d4, 0xfafafa,
];

function rgb(color: string): number | undefined {
  const probe = document.createElement("span");
  probe.style.color = color;

  if (!probe.style.color) return undefined;

  // CSS colors can be oklch(), color(srgb), rgba() or hex. Let the browser resolve
  // them rather than treating the first three numbers as 8-bit RGB channels.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");

  if (!context) return undefined;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const channels = context.getImageData(0, 0, 1, 1).data;

  return (channels[0]! << 16) | (channels[1]! << 8) | channels[2]!;
}

function isDark(color: number): boolean {
  const red = (color >> 16) & 0xff;
  const green = (color >> 8) & 0xff;
  const blue = color & 0xff;

  return red * 0.2126 + green * 0.7152 + blue * 0.0722 < 128;
}

function terminalColors(host: HTMLElement) {
  const computed = getComputedStyle(host);

  // WTerm writes --term-* inline. Read the owning app's semantic colors so a
  // subsequent theme change does not feed the terminal's previous colors back into itself.
  const background =
    rgb(computed.getPropertyValue("--terminal-background")) ??
    rgb(computed.backgroundColor) ??
    0xffffff;

  const dark = isDark(background);
  const palette = dark ? darkPalette : lightPalette;

  const foreground =
    rgb(computed.getPropertyValue("--terminal-foreground")) ??
    rgb(computed.color) ??
    (dark ? 0xd4d4d8 : 0x18181b);

  return {
    foreground,
    background,
    cursor: foreground,
    palette,
  };
}

// effect-boundary: WTerm's browser DOM/WASM lifecycle and callback interface are native Promise contracts
export async function createTerminalRenderer(
  host: HTMLElement,
  options: TerminalRendererOptions,
): Promise<TerminalRenderer> {
  options.signal?.throwIfAborted();

  const colors = terminalColors(host);

  const core = await GhosttyCore.load({
    foregroundColor: `#${colors.foreground.toString(16).padStart(6, "0")}`,
    backgroundColor: `#${colors.background.toString(16).padStart(6, "0")}`,
    imageStorageLimit: 0,
    scrollbackLimit: 2 * 1024 * 1024,
  });

  if (options.signal?.aborted) {
    core.dispose();
    options.signal.throwIfAborted();
  }

  let terminal: WTerm | undefined;
  let disposed = false;

  try {
    terminal = new WTerm(host, {
      core,
      autoResize: true,
      cursorBlink: true,
      webmcp: false,
      onData: options.onData,
      onResize: options.onResize,
      onSearchChange: options.onSearchChange,
    });
    await terminal.init();
    options.signal?.throwIfAborted();
  } catch (error) {
    terminal?.destroy();
    core.dispose();
    throw error;
  }

  const syncTheme = () => {
    if (disposed) return;

    terminal?.setThemeColors(terminalColors(host));
  };

  syncTheme();

  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const colorScheme = matchMedia("(prefers-color-scheme: dark)");
  colorScheme.addEventListener("change", syncTheme);

  return {
    get rows() {
      return terminal?.rows ?? 24;
    },
    get cols() {
      return terminal?.cols ?? 80;
    },
    write: (text) => terminal?.write(text),
    focus: () => terminal?.focus(),
    search: (query) => terminal?.search(query),
    findNext: () => terminal?.findNext() ?? false,
    findPrevious: () => terminal?.findPrevious() ?? false,
    clearSearch: () => terminal?.clearSearch(),
    destroy: () => {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      colorScheme.removeEventListener("change", syncTheme);
      terminal?.destroy();
      core.dispose();
      terminal = undefined;
    },
  };
}
