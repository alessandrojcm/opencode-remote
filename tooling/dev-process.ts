import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { frontendEnvironment, type LocalGateway } from "./dev-runtime.ts";

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;

  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
  }
}

async function cleanProcessGroup(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || process.platform === "win32") return;

  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
    throw error;
  }

  await new Promise<void>((resolve) => setTimeout(resolve, 300));

  try {
    process.kill(-child.pid, 0);
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
  }
}

/** The shared lifecycle seam: startup builds once; tests consume the already-built Worker. */
export async function serveFrontend(gateway: LocalGateway, root = process.cwd()): Promise<void> {
  const child = spawn(process.execPath, [resolve(root, "tooling/dev-frontend.ts")], {
    cwd: root,
    env: frontendEnvironment(process.env, gateway.origin),
    stdio: "inherit",
    detached: process.platform !== "win32",
  });

  await new Promise<void>((resolve, reject) => {
    let stopping: Promise<void> | undefined;
    let shutdownSignal: NodeJS.Signals | undefined;
    let spawnError: Error | undefined;

    const shutdown = () => {
      stopping ??= (async () => {
        await cleanProcessGroup(child);
        await gateway.dispose();
      })();

      return stopping;
    };

    const onSignal = (signal: NodeJS.Signals) => {
      shutdownSignal = signal;
      signalGroup(child, signal);
    };

    const onInterrupt = () => onSignal("SIGINT");
    const onTerminate = () => onSignal("SIGTERM");
    // A library shutdown hook may exit early; the actual frontend is one owned Node process.
    const onExit = () => signalGroup(child, "SIGTERM");
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
    process.once("exit", onExit);
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => {
      void shutdown().then(() => {
        process.off("SIGINT", onInterrupt);
        process.off("SIGTERM", onTerminate);
        process.off("exit", onExit);

        if (spawnError) {
          reject(
            new Error(
              "Could not start the PWA development server; verify the local Node/Vite installation.",
            ),
          );

          return;
        }

        if (shutdownSignal) process.exitCode = shutdownSignal === "SIGINT" ? 130 : 143;
        else if (signal) process.exitCode = signal === "SIGINT" ? 130 : 1;
        else process.exitCode = code ?? 1;
        resolve();
      }, reject);
    });
  });
}
