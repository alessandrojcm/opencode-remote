/**
 * THROWAWAY SPIKE — the Brain as a Dynamic Durable Object Facet.
 *
 * This module is bundled once at build time (`pnpm build:facet`) and shipped to
 * the supervisor as text. At runtime the supervisor hands it to Worker Loader
 * together with the agent's freshly bundled `plugin.js`, so OpenCode and the
 * agent-written plugin share one isolate and the facet's native SQLite.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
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
  __brainModuleEvaluatedAt?: number;
  __brainIsolateId?: string;
};

// One id per isolate (module evaluation), as opposed to the per-facet marker.
// Random values aren't allowed at global scope, so it's created on first use.
const isolateId = () => (probeGlobal.__brainIsolateId ??= crypto.randomUUID());

const PLUGIN_ID = "agent-native-plugin";
// The supervisor supplies `globalOutbound`; this host only exists there.
const FAKE_MODEL_BASE_URL = "https://fake-model.internal/v1";

function asError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * A harmless entrypoint the supervisor calls on a candidate revision before
 * the swap. It forces isolate creation, compilation and evaluation of the full
 * module set (OpenCode + plugin) without touching any facet storage.
 */
export class Warmup extends WorkerEntrypoint {
  async ping() {
    return { isolateId: isolateId(), evaluatedAt: probeGlobal.__brainModuleEvaluatedAt };
  }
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
    const opencode = await createOpenCode({
      storage: this.ctx.storage,
      models: { fetch: false },
      config: {
        model: "fake/slow",
        providers: {
          fake: {
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: FAKE_MODEL_BASE_URL, apiKey: "spike" },
            models: { slow: { name: "Fake slow model" } },
          },
        },
      } as never,
    });
    const bootMs = Date.now() - startedAt;

    // A non-literal specifier keeps the build-time bundler from resolving it.
    // At runtime Worker Loader supplies `plugin.js` in the same module graph.
    const specifier = "./plugin.js";
    const registerStartedAt = Date.now();
    const plugin = (await import(specifier)) as { default: Parameters<OpenCode["plugin"]>[0] };
    await opencode.plugin(plugin.default);
    return { opencode, bootMs, pluginRegisterMs: Date.now() - registerStartedAt };
  }

  private identity() {
    return {
      isolateId: isolateId(),
      facetMarker: probeGlobal.__brainIsolateMarker,
      moduleEvaluatedAt: probeGlobal.__brainModuleEvaluatedAt,
      constructedAt: this.constructedAt,
    };
  }

  /**
   * The activation signal: OpenCode's own plugin inventory for the default
   * Location. Listing boots the Location (where plugins activate) and only
   * answers after activation settles, so no timeout or global flag is needed.
   */
  async activation() {
    const startedAt = Date.now();
    let ready;
    try {
      ready = await this.ready;
    } catch (error) {
      return { booted: false as const, error: asError(error), ...this.identity() };
    }
    const listed = await this.settledInventory(ready.opencode).catch((error: unknown) => ({ error: asError(error) }));
    const listMs = Date.now() - startedAt;
    if ("error" in listed) return { booted: true as const, bootMs: ready.bootMs, listMs, error: listed.error, ...this.identity() };
    const sdk = listed.data.filter((plugin) => plugin.source.type === "sdk");
    const agent = listed.data.find((plugin) => plugin.id === PLUGIN_ID);
    return {
      booted: true as const,
      bootMs: ready.bootMs,
      pluginRegisterMs: ready.pluginRegisterMs,
      listMs,
      sinceConstructionMs: Date.now() - this.constructedAt,
      location: listed.location,
      settle: { updatesSeen: listed.updatesSeen, settleMs: (listed as { settleMs?: number }).settleMs, timedOut: (listed as { timedOut?: boolean }).timedOut ?? false },
      sdkPlugins: sdk,
      agentPlugin: agent ?? null,
      // Set by the sample plugin's setup(); kept to cross-check the inventory.
      setupProbe: probeGlobal.__agentPluginProbe ?? null,
      ...this.identity(),
    };
  }

  /**
   * `plugin.list()` boots the Location but answers before its first activation
   * settles, so a fresh facet can report an empty inventory. A requested plugin
   * appears there (as `active` or `failed`) only once its setup has finished,
   * and every inventory change publishes `plugin.updated`. Wait on that event
   * instead of polling a flag. The cap only guards a setup() that never returns.
   */
  private async settledInventory(opencode: OpenCode, capMs = 30_000) {
    const abort = new AbortController();
    let wake: (() => void) | undefined;
    let updates = 0;
    void (async () => {
      for await (const event of opencode.events.subscribe({ signal: abort.signal })) {
        if ((event as { type?: string }).type === "plugin.updated") {
          updates++;
          wake?.();
        }
      }
    })().catch(() => undefined);
    try {
      const startedAt = Date.now();
      const deadline = startedAt + capMs;
      for (;;) {
        const listed = await opencode.plugin.list();
        if (listed.data.some((plugin) => plugin.id === PLUGIN_ID)) return { ...listed, updatesSeen: updates, settleMs: Date.now() - startedAt };
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { ...listed, updatesSeen: updates, timedOut: true };
        // Re-list on the next update; the 1 s tick covers an update published before we subscribed.
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, Math.min(remaining, 1_000));
        });
      }
    } finally {
      abort.abort();
    }
  }

  /** Kept for the earlier routes; now driven by `activation()`. */
  async probe() {
    const result = await this.activation();
    const state = "agentPlugin" in result ? result.agentPlugin?.state : undefined;
    const setupProbe = (result as { setupProbe?: PluginProbe | null }).setupProbe;
    return {
      ...result,
      plugin: state?.status === "active" ? (setupProbe ?? state) : null,
      sameIsolate: setupProbe?.isolateMarker === probeGlobal.__brainIsolateMarker,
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

  /** Starts a model turn on the fake provider and returns without waiting. */
  async startTurn(text: string) {
    const { opencode } = await this.ready;
    const session = await opencode.sessions.create({ title: `turn:${text.slice(0, 32)}` });
    const inbox = await opencode.sessions.prompt({ sessionID: session.id, text });
    return { sessionID: session.id, inbox, ...this.identity() };
  }

  async turnStatus(sessionID: string) {
    const { opencode } = await this.ready;
    const [session, active, context] = await Promise.all([
      opencode.sessions.get({ sessionID }),
      opencode.sessions.active(),
      opencode.sessions.context({ sessionID }).catch((error: unknown) => ({ error: asError(error) })),
    ]);
    return { session, active: active[sessionID] ?? null, context, ...this.identity() };
  }

  /** An in-flight RPC the supervisor can abort under. */
  async slow(ms: number) {
    const startedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { sleptMs: Date.now() - startedAt, ...this.identity() };
  }

  /** `GET /events`: OpenCode's live event stream as SSE, as the PWA would read it. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/events") return new Response("Not found", { status: 404 });
    const { opencode } = await this.ready;
    const encoder = new TextEncoder();
    const identity = this.identity();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(`event: facet\ndata: ${JSON.stringify(identity)}\n\n`));
        try {
          for await (const event of opencode.events.subscribe({ signal: request.signal })) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }
}

// Last statement of the bundle: everything above (including OpenCode) has evaluated.
probeGlobal.__brainModuleEvaluatedAt = Date.now();
