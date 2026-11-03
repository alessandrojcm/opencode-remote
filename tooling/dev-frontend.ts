import { resolve } from "node:path";
import { createServer } from "vite";

// A single frontend process avoids pnpm/vp's nested process groups during dev shutdown.
const port = Number(process.env.PWA_DEV_PORT ?? "5173");

if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PWA_DEV_PORT must be a valid listen port.");

const server = await createServer({
  root: resolve("pwa"),
  configFile: resolve("pwa/vite.config.ts"),
  server: { host: "localhost", port, strictPort: true },
});

try {
  await server.listen();
  server.printUrls();
  server.bindCLIShortcuts({ print: true });
} catch (error) {
  await server.close();
  throw error;
}
