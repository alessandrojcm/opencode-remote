import { createServer } from "node:http";
import { Schema } from "effect";

const MAX_KEEP_AWAKE_MS = 3_600_000;

const Write = Schema.fromJsonString(Schema.Struct({ duration_ms: Schema.Number }));

/**
 * The Sprite runtime socket's `/v1/self/keep-awake` on a unix socket, for emitted Brains: one
 * lease, set by `POST {duration_ms}` (at most an hour) and released by an idempotent `DELETE`.
 * Anything else is 404, as the real socket answers. `fakeKeepAwakeLayer` is the in-process form.
 */
export function fakeKeepAwakeSocket(socket: string) {
  let until: number | null = null;
  const requests: string[] = [];

  const server = createServer((request, response) => {
    let body = "";

    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      requests.push(`${request.method} ${request.url} ${request.headers.host}`);

      if (request.url !== "/v1/self/keep-awake") {
        response.writeHead(404).end('{"error":"not found"}');

        return;
      }

      if (request.method === "DELETE") {
        until = null;
        response.writeHead(200).end('{"keep_awake_until_ms":null}');

        return;
      }

      const write = request.method === "POST" ? Schema.decodeUnknownOption(Write)(body) : undefined;

      if (
        write?._tag !== "Some" ||
        write.value.duration_ms <= 0 ||
        write.value.duration_ms > MAX_KEEP_AWAKE_MS
      ) {
        response.writeHead(400).end('{"error":"invalid keep-awake"}');

        return;
      }

      until = Date.now() + write.value.duration_ms;
      response.writeHead(200).end(JSON.stringify({ keep_awake_until_ms: until }));
    });
  });

  return {
    server,
    requests,
    /** Whether a lease is live now. */
    held: () => until !== null && until > Date.now(),
    listen: () => new Promise<void>((done) => server.listen(socket, done)),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
