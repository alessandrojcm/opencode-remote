import { ServerFetch } from "@opencode/server/fetch";
import { Effect } from "effect";
import { resolve } from "node:path";
import { OPENCODE_VERSION } from "../src/brain-plugins/host.ts";

// Isolated, authenticated compatibility probe; not the product Brain boot path.
const root = process.env.NODE_EMBEDDED_SMOKE_ROOT;

if (!root) throw new Error("NODE_EMBEDDED_SMOKE_ROOT is required");

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const handler = yield* ServerFetch.make({
        password: "local-node-smoke",
        database: { path: resolve(root, "opencode.db") },
        config: {
          directory: resolve(root, "config"),
          project: false,
          claude: false,
          content: "{}",
        },
        models: { snapshot: true, fetch: false },
        fs: { fff: false, filewatcher: false },
        events: { persist: false },
        pty: { root: resolve(root, "pty") },
        app: { name: "node-embedding-smoke", version: OPENCODE_VERSION },
      });

      yield* Effect.promise(async () => {
        const unauthorized = await handler(new Request("http://localhost/api/info"));

        const response = await handler(
          new Request("http://localhost/api/info", {
            headers: {
              Authorization: `Basic ${Buffer.from("opencode:local-node-smoke").toString("base64")}`,
            },
          }),
        );

        console.log(
          `NODE_EMBEDDED_SMOKE=${JSON.stringify({ unauthorized: unauthorized.status, status: response.status, info: await response.json() })}`,
        );
      });
    }),
  ),
);
