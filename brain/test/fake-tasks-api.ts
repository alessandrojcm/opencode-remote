import { createServer } from "node:http";
import { Schema } from "effect";

const Upsert = Schema.fromJsonString(Schema.Struct({ expire: Schema.Number }));

/**
 * The Sprite Tasks API as the docs describe it, on a unix socket: upsert with PUT, idempotent
 * DELETE (404 when missing), and GET listing with `expires_at`.
 */
export function fakeTasksApi(socket: string) {
  const tasks = new Map<string, number>();
  const requests: string[] = [];

  const server = createServer((request, response) => {
    let body = "";

    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      requests.push(`${request.method} ${request.url} ${request.headers.host}`);

      const name = decodeURIComponent(request.url?.replace(/^\/v1\/tasks\/?/, "") ?? "");

      if (name && !/^[a-z0-9-]+$/.test(name)) {
        response
          .writeHead(400)
          .end("task name must contain only lowercase letters, numbers, and dashes");

        return;
      }

      if (request.method === "PUT" && name) {
        const { expire } = Schema.decodeUnknownSync(Upsert)(body);

        tasks.set(name, Date.now() + expire * 1000);
        response.writeHead(200).end("{}");
      } else if (request.method === "DELETE" && name) {
        response.writeHead(tasks.delete(name) ? 204 : 404).end();
      } else if (request.method === "GET" && !name) {
        response.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            tasks: [...tasks].map(([task, expires]) => ({
              name: task,
              started_at: new Date().toISOString(),
              expires_at: new Date(expires).toISOString(),
            })),
          }),
        );
      } else response.writeHead(400).end("bad request");
    });
  });

  return {
    server,
    requests,
    /** Names of the tasks held now. */
    held: () =>
      [...tasks].flatMap(([name, expires]) => (expires > Date.now() ? [name] : [])).sort(),
    listen: () => new Promise<void>((done) => server.listen(socket, done)),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
