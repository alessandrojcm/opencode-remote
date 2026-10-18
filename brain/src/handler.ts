import { Health } from "@remote-opencode/contracts";
import { Effect, Schema } from "effect";

export function handleRequest(request: Request): Promise<Response> {
  if (new URL(request.url).pathname !== "/healthz")
    return Promise.resolve(new Response("Not found", { status: 404 }));

  return Effect.runPromise(
    Effect.sync(() =>
      Response.json(Schema.decodeUnknownSync(Health)({ service: "brain", status: "ok" })),
    ),
  );
}
