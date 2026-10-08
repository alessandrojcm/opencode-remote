/**
 * THROWAWAY SPIKE — retain the Namespace gateway's 403 diagnostics that the
 * SDK normally discards. It creates one labelled Devbox and deletes it even
 * when the agent connection is refused. No token is logged.
 *
 * Run: fnox exec -- pnpm diagnose:namespace
 */
import type { IncomingMessage } from "node:http";
import WebSocket from "ws";

const token = process.env.NSC_TOKEN;
if (!token) {
  throw new Error("NSC_TOKEN is required; run this probe through `fnox exec --`.");
}

const emit = WebSocket.prototype.emit;
WebSocket.prototype.emit = function patchedEmit(event: string | symbol, ...args: unknown[]) {
  if (event === "unexpected-response") {
    const response = args[1] as IncomingMessage;
    const headers = Object.fromEntries(
      Object.entries(response.headers).filter(([name]) => !["set-cookie", "authorization"].includes(name.toLowerCase())),
    );
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    response.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8").slice(0, 2_000);
      console.error("Gateway rejection diagnostics:");
      console.error(JSON.stringify({ statusCode: response.statusCode, headers, body }, null, 2));
      emit.call(this, event, ...args);
    });
    // Do not let the SDK's listener terminate the socket before Node drains
    // the HTTP rejection body. Re-emit the event once diagnostics are kept.
    response.resume();
    return true;
  }

  return emit.call(this, event, ...args);
};

const { fromBearerToken } = await import("@namespacelabs/sdk/auth");
const { createDevboxClient } = await import("@namespacelabs/sdk/devbox");
const client = createDevboxClient({ tokenSource: fromBearerToken(token) });
const name = `brain-gateway-diagnostic-${Date.now().toString(36)}`;
let devbox: Awaited<ReturnType<typeof client.devboxes.create>> | undefined;

try {
  devbox = await client.devboxes.create({
    name,
    imageName: "builtin:default",
    size: "s",
    ephemeral: true,
    labels: { "opencode-spike": "brain-to-devbox-gateway-diagnostic" },
  });
  console.log(`Devbox: ${devbox.info.id}; backing instance: ${devbox.info.instanceId ?? "not returned"}`);
  await devbox.exec(["sh", "-lc", "true"]);
} finally {
  if (devbox) await devbox.delete();
  client.close();
}
