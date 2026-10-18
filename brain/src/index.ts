import { createServer } from "node:http";
import { Schema } from "effect";
import { handleRequest } from "./handler.ts";

// OpenCode embedding and routed host seams belong to ticket 31.
if (import.meta.main) {
  const server = createServer(async (request, response) => {
    try {
      // Only scaffold liveness is served here; this is not a product proxy.
      const result = await handleRequest(
        new Request(new URL(request.url ?? "/", "http://127.0.0.1"), { method: request.method }),
      );

      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      console.error("Brain scaffold request failed", error);
      response.writeHead(500).end();
    }
  });

  server.listen(Number(process.env.PORT ?? 4096), "127.0.0.1", () => {
    const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(
      server.address(),
    );

    console.log(`Brain scaffold listening at http://127.0.0.1:${address.port}/`);
  });
  process.once("SIGTERM", () => server.close());
  process.once("SIGINT", () => server.close());
}
