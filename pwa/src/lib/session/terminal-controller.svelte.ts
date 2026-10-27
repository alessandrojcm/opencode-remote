import type { TerminalEvent, TerminalHandle } from "./terminal.js";

// effect-boundary: Svelte state and browser event handlers use the application's existing runtime
export function createTerminalController(
  open: (emit: (event: TerminalEvent) => void) => Promise<TerminalHandle>,
  run: <A, E>(effect: import("effect").Effect.Effect<A, E>) => Promise<A>,
  output: (text: string) => void,
  connected: () => void,
) {
  let status = $state("Opening Sandbox terminal…");
  let disconnected = $state(false);
  let handle: TerminalHandle | undefined;
  let starting: Promise<void> | undefined;
  let closing = false;

  // effect-boundary: Promise-facing Svelte event handler delegates transport to the runtime
  const connect = async () => {
    if (!handle || closing) return;
    disconnected = false;
    status = "Connecting to Sandbox terminal…";

    try {
      await run(handle.connect);
    } catch {
      disconnected = true;
      status = "Could not connect to the Sandbox terminal.";
    }
  };

  const start = () => {
    // effect-boundary: serializes the Svelte mount and unmount lifecycle
    starting = (async () => {
      try {
        handle = await open((event) => {
          if (closing) return;

          if (event.type === "output") output(event.text);
          else if (event.type === "connected") {
            status = "Sandbox terminal connected";
            connected();
          } else {
            disconnected = true;
            status =
              event.type === "error"
                ? "Terminal connection failed."
                : "Terminal disconnected or closed.";
          }
        });

        if (!closing) await connect();
      } catch {
        if (!closing) {
          disconnected = true;
          status = "Could not open the Sandbox terminal.";
        }
      }
    })();

    return starting;
  };

  return {
    get status() {
      return status;
    },
    get disconnected() {
      return disconnected;
    },
    get hasTerminal() {
      return !!handle;
    },
    start,
    connect,
    input: (text: string) => {
      if (handle && !closing) void run(handle.send(text));
    },
    // effect-boundary: browser detach leaves the server Pty available for recovery
    disconnect: async () => {
      closing = true;
      await starting;

      if (handle) await run(handle.disconnect);
    },
    resize: (rows: number, cols: number) => {
      if (handle && !closing)
        void run(handle.resize(rows, cols)).catch(() => {
          status = "Terminal resize failed.";
        });
    },
    // effect-boundary: Promise-facing Svelte teardown awaits the runtime
    close: async () => {
      closing = true;
      await starting;

      if (!handle) return true;

      try {
        await run(handle.close);
        handle = undefined;

        return true;
      } catch {
        closing = false;
        status = "Could not remove the Sandbox terminal. Try closing it again.";

        return false;
      }
    },
    initFailed: () => {
      disconnected = true;
      status = "Could not initialize the terminal display.";
    },
  };
}
