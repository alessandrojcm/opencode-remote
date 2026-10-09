/**
 * THROWAWAY SPIKE — lean entry for Facet Brain hot-swap hardening.
 *
 * Only the supervisor, the fake model and the edge token check. No Container,
 * so deploying it doesn't need Docker. See `SPIKE.md`.
 */
import { BrainSupervisor } from "./brain-supervisor";

export { BrainSupervisor, FakeModel, PluginBundler } from "./brain-supervisor";

interface Env {
  BRAIN_SUPERVISOR: DurableObjectNamespace<BrainSupervisor>;
  SPIKE_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (env.SPIKE_TOKEN !== undefined && request.headers.get("authorization") !== `Bearer ${env.SPIKE_TOKEN}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (!url.pathname.startsWith("/spike/facet")) return new Response("Not found", { status: 404 });
    const supervisor = env.BRAIN_SUPERVISOR.get(env.BRAIN_SUPERVISOR.idFromName("spike-user"));
    return supervisor.fetch(new Request(`https://brain.internal${url.pathname}${url.search}`, request));
  },
};
