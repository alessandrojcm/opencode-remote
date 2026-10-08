/**
 * THROWAWAY SPIKE — the Brain as a Dynamic Durable Object Facet.
 *
 * This module is bundled once at build time (`pnpm build:facet`) and shipped to
 * the supervisor as text. At runtime the supervisor hands it to Worker Loader
 * together with the agent's freshly bundled `plugin.js`, so OpenCode and the
 * agent-written plugin share one isolate and the facet's native SQLite.
 */
import { DurableObject } from "cloudflare:workers";
import { create as createOpenCode } from "@opencode/sdk/workerd";

type OpenCode = Awaited<ReturnType<typeof createOpenCode>>;

interface PluginProbe {
  revision: string;
  setupAt: string;
  tools: string[];
  hookRegistered: boolean;
  isolateMarker: string | undefined;
  toolOutput?: unknown;
  toolError?: string;
}

const probeGlobal = globalThis as typeof globalThis & {
  __brainIsolateMarker?: string;
  __agentPluginProbe?: PluginProbe;
};

function asError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export class Brain extends DurableObject<Cloudflare.Env> {
  private readonly ready: Promise<{ opencode: OpenCode; bootMs: number; pluginRegisterMs: number }>;
  private readonly constructedAt = Date.now();

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // Reset per facet instance: a reused isolate must not report stale setup.
    probeGlobal.__brainIsolateMarker = crypto.randomUUID();
    probeGlobal.__agentPluginProbe = undefined;
    this.ready = this.boot();
  }

  private async boot() {
    const startedAt = Date.now();
    const opencode = await createOpenCode({ storage: this.ctx.storage });
    const bootMs = Date.now() - startedAt;

    // A non-literal specifier keeps the build-time bundler from resolving it.
    // At runtime Worker Loader supplies `plugin.js` in the same module graph.
    const specifier = "./plugin.js";
    const registerStartedAt = Date.now();
    const plugin = (await import(specifier)) as { default: Parameters<OpenCode["plugin"]>[0] };
    await opencode.plugin(plugin.default);
    return { opencode, bootMs, pluginRegisterMs: Date.now() - registerStartedAt };
  }

  /** Waits for the plugin's native `setup()` to run inside this isolate. */
  async probe() {
    let ready;
    try {
      ready = await this.ready;
    } catch (error) {
      return { booted: false, error: asError(error) };
    }
    // Listing plugins boots a Location, which is where OpenCode activates
    // plugins; it also reports activation failures.
    let plugins: unknown;
    try {
      plugins = await ready.opencode.plugin.list();
    } catch (error) {
      plugins = { error: asError(error) };
    }
    const deadline = Date.now() + 10_000;
    while (!probeGlobal.__agentPluginProbe && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const plugin = probeGlobal.__agentPluginProbe;
    return {
      booted: true,
      bootMs: ready.bootMs,
      pluginRegisterMs: ready.pluginRegisterMs,
      sinceConstructionMs: Date.now() - this.constructedAt,
      brainIsolateMarker: probeGlobal.__brainIsolateMarker,
      plugin: plugin ?? null,
      plugins,
      sameIsolate: plugin?.isolateMarker === probeGlobal.__brainIsolateMarker,
    };
  }

  /** Writes OpenCode-owned and raw facet state to prove SQLite survives swaps. */
  async writeState(label: string) {
    const { opencode } = await this.ready;
    const session = await opencode.sessions.create({ title: `facet-spike:${label}` });
    this.ctx.storage.kv.put("spike.label", label);
    return { sessionID: session.id, label };
  }

  async readState() {
    const { opencode } = await this.ready;
    const sessions = await opencode.sessions.list();
    return {
      label: this.ctx.storage.kv.get("spike.label") ?? null,
      sessions: sessions.data.map((session) => session.title),
    };
  }

  /** Checks the DO features OpenCode recovery and the Devbox lifecycle rely on. */
  async scheduleAlarm() {
    await this.ctx.storage.setAlarm(Date.now() + 2_000);
    return { scheduled: true };
  }

  async alarm() {
    this.ctx.storage.kv.put("spike.alarmFiredAt", new Date().toISOString());
  }

  async alarmStatus() {
    return {
      firedAt: this.ctx.storage.kv.get("spike.alarmFiredAt") ?? null,
      pending: await this.ctx.storage.getAlarm(),
    };
  }
}
