/**
 * THROWAWAY SPIKE — Brain-to-Devbox walking skeleton.
 *
 * This deliberately boots OpenCode's supported workerd profile in a Durable
 * Object. It does not yet attach the Namespace Devbox to OpenCode: the
 * maintained Namespace command transport depends on Node HTTP/2, which
 * workerd does not implement. `scripts/probe-namespace.ts` exercises the
 * same Devbox path from Node to establish that boundary.
 */
import { create as createOpenCode } from "@opencode/sdk/workerd";

export interface Env {
  BRAIN: DurableObjectNamespace;
}

export class Brain {
  private readonly opencode: ReturnType<typeof createOpenCode>;

  constructor(
    private readonly state: DurableObjectState,
    _env: Env,
  ) {
    // The workerd profile stores OpenCode's SQLite database in DO storage and
    // keeps persisted events enabled for eviction recovery.
    this.opencode = createOpenCode({ storage: state.storage });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      const startedAt = Date.now();
      await this.opencode;

      return Response.json({
        brain: "ready",
        openCodeWorkerdBootMs: Date.now() - startedAt,
        transport: "Namespace Node SDK probe runs outside workerd",
      });
    }

    return new Response("Not found", { status: 404 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      const id = env.BRAIN.idFromName("spike-user");
      return env.BRAIN.get(id).fetch("https://brain.internal/health");
    }

    return new Response("Not found", { status: 404 });
  },
};
