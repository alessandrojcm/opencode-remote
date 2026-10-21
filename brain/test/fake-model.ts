import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Schema } from "effect";

/** One model reply: text streamed slowly, or a single tool call. */
export type Reply =
  | { readonly text: string; readonly seconds?: number }
  | { readonly tool: string; readonly input: Readonly<Record<string, Schema.Json>> };

/** What the fake reads of a chat completions request. */
const Completion = Schema.fromJsonString(
  Schema.Struct({ tools: Schema.optional(Schema.Array(Schema.Json)) }),
);

type Delta = Readonly<Record<string, Schema.Json>>;

/**
 * A fake OpenAI-compatible chat completions endpoint, so integration tests can run real turns
 * offline. Each agent-turn request takes the next queued reply; with none queued it answers
 * "done".
 * `slow` text replies stream one chunk per second, which keeps the Session executing.
 */
export async function startFakeModel() {
  const queue: Reply[] = [];
  const requests: (typeof Completion.Type)[] = [];

  const chunk = (response: ServerResponse, delta: Delta, finish?: string) =>
    response.write(
      `data: ${JSON.stringify({
        id: "chatcmpl-fake",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "slow",
        choices: [{ index: 0, delta, finish_reason: finish ?? null }],
      })}\n\n`,
    );

  const reply = async (request: IncomingMessage, response: ServerResponse) => {
    let body = "";

    for await (const part of request) body += String(part);

    const parsed = Schema.decodeUnknownSync(Completion)(body || "{}");

    requests.push(parsed);

    // Side requests (titles) carry no tools; only agent turns take queued replies.
    const next: Reply = parsed.tools?.length
      ? (queue.shift() ?? { text: "done" })
      : { text: "Title" };

    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    chunk(response, { role: "assistant" });

    if ("tool" in next) {
      chunk(response, {
        tool_calls: [
          {
            index: 0,
            id: `call_${requests.length}`,
            type: "function",
            function: { name: next.tool, arguments: JSON.stringify(next.input) },
          },
        ],
      });
      chunk(response, {}, "tool_calls");
    } else {
      const seconds = next.seconds ?? 0;

      for (let second = 0; second < seconds && !response.destroyed; second++) {
        chunk(response, { content: "." });
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }

      chunk(response, { content: next.text });
      chunk(response, {}, "stop");
    }

    response.write(
      `data: ${JSON.stringify({
        id: "chatcmpl-fake",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "slow",
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  };

  const server = createServer((request, response) => {
    if (request.method === "POST" && request.url?.endsWith("/chat/completions"))
      void reply(request, response).catch(() => response.destroy());
    else response.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  // SAFETY: a server listening on a TCP host and port reports an AddressInfo, not a path.
  const { port } = server.address() as AddressInfo;

  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    queue: (...replies: Reply[]) => void queue.push(...replies),
    requests: () => requests,
    /** Global OpenCode config that makes `fake/slow` the default model. */
    config: () => ({
      model: "fake/slow",
      providers: {
        fake: {
          name: "Fake",
          package: "@ai-sdk/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "fake" },
          models: { slow: { name: "Slow", capabilities: { tools: true } } },
        },
      },
    }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
