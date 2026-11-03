import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, createConnection } from "node:net";
import { Predicate } from "effect";
import { expect, test } from "vite-plus/test";
import { safeEnvironment } from "../dev-runtime.ts";

function stopOwnedProcess(pid: number) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
    throw error;
  }
}

function listenerOpen(port: number, host = "localhost"): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error("Could not determine the dev listener's state."));
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error) => {
      socket.destroy();

      if ("code" in error && error.code === "ECONNREFUSED") resolve(false);
      else reject(error);
    });
  });
}

test.each(["SIGTERM", "SIGINT"] as const)(
  "stopping integrated dev with %s closes both the gateway and the actual frontend listener",
  async (signal) => {
    const reserve = createServer();
    await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
    const address = reserve.address();

    if (!address || Predicate.isString(address)) throw new Error("No test port");
    const port = address.port;
    await new Promise<void>((resolve) =>
      reserve.close(() => {
        resolve();
      }),
    );

    const child = spawn(process.execPath, ["tooling/test/fixtures/dev-process.ts"], {
      env: {
        ...safeEnvironment(process.env),
        PWA_DEV_PORT: String(port),
        BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
        BRAIN_SPRITE_TOKEN: "fixture",
        BRAIN_PASSWORD: "fixture",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output = `${output}${chunk}`.slice(-100_000);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      output = `${output}${chunk}`.slice(-100_000);
    });
    const exit = once(child, "exit");
    const url = `http://localhost:${port}/api/healthz`;
    let frontendPID: number | undefined;

    try {
      await expect
        .poll(
          async () =>
            fetch(url, { signal: AbortSignal.timeout(3000) })
              .then((response) => response.status)
              .catch(() => 0),
          { timeout: 45_000 },
        )
        .toBe(200);
      const gateway = output.match(/Local gateway ready at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      expect(gateway).toBeDefined();
      const tree = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,command="], { encoding: "utf8" });

      for (const line of tree.split("\n")) {
        const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);

        if (
          match &&
          Number(match[2]) === child.pid &&
          match[3]!.includes("tooling/dev-frontend.ts")
        )
          frontendPID = Number(match[1]);
      }

      child.kill(signal);
      await exit;
      await expect.poll(() => listenerOpen(port), { timeout: 5000 }).toBe(false);
      await expect(listenerOpen(Number(new URL(gateway!).port), "127.0.0.1")).resolves.toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exit;
      }

      if (frontendPID) stopOwnedProcess(frontendPID);

      // Cleanup is scoped to the exact frontend command and this test's unique port, including a
      // failed assertion against an orphaned wrapper/child. Never stop another developer's server.
      const processes = execFileSync("ps", ["-ax", "-o", "pid=,command="], { encoding: "utf8" });

      for (const line of processes.split("\n")) {
        const match = line.match(/^\s*(\d+)\s+(.+)$/);

        if (!match || !match[2]!.includes(`--port ${port} --strictPort`)) continue;

        stopOwnedProcess(Number(match[1]));
      }

      child.stdout.destroy();
      child.stderr.destroy();
    }
  },
  60_000,
);
