/**
 * THROWAWAY SPIKE — the Brain as a Dynamic Durable Object Facet.
 *
 * This module is bundled once at build time (`pnpm build:facet`) and shipped to
 * the supervisor as text. At runtime the supervisor hands it to Worker Loader
 * together with the agent's freshly bundled `plugin.js`, so OpenCode and the
 * agent-written plugin share one isolate and the facet's native SQLite.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { Effect, Exit, Fiber, Scope, Stream } from "effect";
import { create as createOpenCode, type Interface as OpenCode } from "@opencode/sdk/workerd/effect";
import { fromPromise } from "@opencode/plugin/promise/adapter";
import type { Plugin as EffectPlugin } from "@opencode/plugin/effect/plugin";
import { RUNTIME_MODULES_MODE, runtimeModules } from "./generated/runtime-modules";

// The Effect SDK, unlike the Promise one, registers Effect plugins as they are
// (vanilla's module loader accepts both `{ id, effect }` and `{ id, setup }`).
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
// The Effect client decodes into Schema class instances, which DO RPC can't clone.
const plain = <A>(value: A): A => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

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
  __opencodeRuntimeModules?: Record<string, unknown>;
};

// The host's own `effect` and `@opencode/plugin` instances, which the plugin's
// external imports resolve to through the supervisor's shim modules (as Bun's
// `Bun.plugin` runtime modules do in vanilla OpenCode).
probeGlobal.__opencodeRuntimeModules = runtimeModules;

// One id per isolate (module evaluation), as opposed to the per-facet marker.
// Random values aren't allowed at global scope, so it's created on first use.
const isolateId = () => (probeGlobal.__brainIsolateId ??= crypto.randomUUID());
/** Memory headroom ballast, retained for the isolate's life. */
const ballastGlobal = globalThis as typeof globalThis & { __facetBallast?: number[][] };

type AnyPlugin = EffectPlugin | Parameters<typeof fromPromise>[0];
type ProjectManifest = Record<string, () => Promise<{ default: AnyPlugin }>>;

/** Per-isolate record of which Project instances were configured, and what their plugins' setup saw. */
interface ProjectState {
  manifest: string[];
  configured: Array<{ key: string; at: number; plugins: number; importMs: number }>;
  setups: Array<Record<string, unknown>>;
  status: Array<{ key: string; id: string; status: "active" | "failed"; error?: string; at: number }>;
}
const projectState = ((globalThis as { __projectState?: ProjectState }).__projectState ??= { manifest: [], configured: [], setups: [], status: [] });

const PLUGIN_ID = "agent-native-plugin";
/** `false`: a Project plugin whose setup fails is marked failed and its Project's Sessions still run, as in vanilla. */
const FATAL_PROJECT_PLUGIN_FAILURES = false;
const PROJECT_SETUP_DEADLINE_MS = 10_000;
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
  private readonly ready: Promise<{ opencode: OpenCode; scope: Scope.Closeable; bootMs: number; pluginRegisterMs: number; pluginShape: string }>;
  private readonly constructedAt = Date.now();

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // Reset per facet instance: a reused isolate must not report stale setup.
    probeGlobal.__brainIsolateMarker = crypto.randomUUID();
    probeGlobal.__agentPluginProbe = undefined;
    projectState.configured = [];
    projectState.setups = [];
    projectState.status = [];
    this.ready = this.boot();
  }

  private async boot() {
    const startedAt = Date.now();
    const scope = await run(Scope.make());
    // Project plugins: the supervisor adds `project-plugins.js` to the Loader set,
    // mapping each Project directory to a lazy import of that Project's plugin.
    const manifestSpecifier = "./project-plugins.js";
    const manifest = ((await import(manifestSpecifier).catch(() => ({ default: {} }))) as { default: ProjectManifest }).default;
    projectState.manifest = Object.keys(manifest);
    const opencode = await run(
      createOpenCode({
      storage: this.ctx.storage,
      models: { fetch: false },
      // One OpenCode for all Projects: Sessions are grouped into SDK instances
      // by Project directory, and each instance is born with that Project's plugins.
      instances: {
        // A Session pinned to its own checkout's plugin revision names it in metadata;
        // otherwise every Session in a Project directory shares one instance.
        key: (session) => {
          const info = session as { location?: { directory?: string }; metadata?: { projectPluginKey?: unknown } };
          return typeof info.metadata?.projectPluginKey === "string" ? info.metadata.projectPluginKey : (info.location?.directory ?? "");
        },
        configure: (key) =>
          Effect.promise(async () => {
            const startedAt = Date.now();
            const load = manifest[key];
            if (load === undefined) {
              projectState.configured.push({ key, at: startedAt, plugins: 0, importMs: 0 });
              return { plugins: [] };
            }
            const plugin = (await load()).default;
            const importMs = Date.now() - startedAt;
            projectState.configured.push({ key, at: startedAt, plugins: 1, importMs });
            const effectPlugin = "effect" in plugin ? plugin : fromPromise(plugin);
            // Location-scoped `plugin.list` never sees instance plugins, so record
            // each Project plugin's setup outcome here for the Brain's own status view.
            return {
              plugins: [
                {
                  ...effectPlugin,
                  effect: (host: Parameters<EffectPlugin["effect"]>[0]) =>
                    // A setup() that never returns would hold the instance's activation, and with
                    // it every call for this Project's Sessions. A Promise setup runs as an
                    // uninterruptible acquire, so a timeout can't interrupt it: run it detached
                    // (it keeps the plugin's Scope from context) and stop waiting at the deadline.
                    Effect.forkDetach(effectPlugin.effect(host)).pipe(
                      Effect.flatMap((fiber) => Fiber.join(fiber)),
                      Effect.timeoutOrElse({ duration: PROJECT_SETUP_DEADLINE_MS, orElse: () => Effect.die(new Error(`setup exceeded ${PROJECT_SETUP_DEADLINE_MS} ms`)) }),
                      Effect.tap(() => Effect.sync(() => projectState.status.push({ key, id: effectPlugin.id, status: "active", at: Date.now() }))),
                      // SDK instances treat a failed instance plugin as fatal for every Session
                      // in the Project (FATAL_PROJECT_PLUGIN_FAILURES). Vanilla only marks that plugin failed.
                      FATAL_PROJECT_PLUGIN_FAILURES
                        ? Effect.tapCause((cause) => Effect.sync(() => projectState.status.push({ key, id: effectPlugin.id, status: "failed", error: String(cause).slice(0, 300), at: Date.now() })))
                        : Effect.catchCause((cause) => Effect.sync(() => projectState.status.push({ key, id: effectPlugin.id, status: "failed", error: String(cause).slice(0, 300), at: Date.now() }))),
                    ),
                } as EffectPlugin,
              ],
            };
          }),
      },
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
      }).pipe(Scope.provide(scope)) as Effect.Effect<OpenCode, unknown>,
    );
    const bootMs = Date.now() - startedAt;

    // A non-literal specifier keeps the build-time bundler from resolving it.
    // At runtime Worker Loader supplies `plugin.js` in the same module graph.
    const specifier = "./plugin.js";
    const registerStartedAt = Date.now();
    const plugin = ((await import(specifier)) as { default: EffectPlugin | Parameters<typeof fromPromise>[0] }).default;
    const shape = "effect" in plugin && typeof plugin.effect === "function" ? "effect" : "promise";
    await run(opencode.plugin("effect" in plugin ? plugin : fromPromise(plugin)));
    return { opencode, scope, bootMs, pluginRegisterMs: Date.now() - registerStartedAt, pluginShape: shape };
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
      pluginShape: ready.pluginShape,
      runtimeModules: { mode: RUNTIME_MODULES_MODE, count: Object.keys(runtimeModules).length },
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
    let wake: (() => void) | undefined;
    let updates = 0;
    const subscription = Effect.runFork(
      Stream.runForEach(opencode.events.subscribe(), (event) =>
        Effect.sync(() => {
          if ((event as { type?: string }).type === "plugin.updated") {
            updates++;
            wake?.();
          }
        }),
      ).pipe(Effect.ignore),
    );
    try {
      const startedAt = Date.now();
      const deadline = startedAt + capMs;
      for (;;) {
        const listed = await run(opencode.plugin.list());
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
      Effect.runFork(Fiber.interrupt(subscription));
    }
  }

  /**
   * Graceful stop before an abort: closing the SDK scope disposes OpenCode's
   * runtime, so every plugin scope closes and its finalizers run. A running
   * turn keeps its execution claim (OpenCode preserves it on graceful
   * shutdown on purpose), so the next facet's boot sweep still resumes it.
   */
  async shutdown() {
    const startedAt = Date.now();
    const { scope } = await this.ready;
    await run(Scope.close(scope, Exit.void));
    return { shutdownMs: Date.now() - startedAt, ...this.identity() };
  }

  async interruptTurn(sessionID: string) {
    const { opencode } = await this.ready;
    return plain(await run(opencode.session.interrupt({ sessionID } as never)));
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
    const session = await run(opencode.session.create({ title: `facet-spike:${label}` } as never));
    this.ctx.storage.kv.put("spike.label", label);
    return { sessionID: session.id, label };
  }

  async readState() {
    const { opencode } = await this.ready;
    const sessions = await run(opencode.session.list());
    return {
      label: this.ctx.storage.kv.get("spike.label") ?? null,
      sessions: sessions.data.map((session) => session.title),
    };
  }

  /** Starts a model turn on the fake provider and returns without waiting. */
  async startTurn(text: string, directory?: string, metadata?: Record<string, string>) {
    const { opencode } = await this.ready;
    const session = await run(
      opencode.session.create({ title: `turn:${text.slice(0, 32)}`, ...(directory ? { location: { directory } } : {}), ...(metadata ? { metadata } : {}) } as never),
    );
    const startedAt = Date.now();
    const inbox = await run(opencode.session.prompt({ sessionID: session.id, text } as never)).catch((error: unknown) => ({ error: asError(error) }));
    return { sessionID: session.id, location: plain((session as { location?: unknown }).location), promptMs: Date.now() - startedAt, inbox: plain(inbox), ...this.identity() };
  }

  /** Prompts an existing Session again (forces its SDK instance to exist). */
  async promptAgain(sessionID: string, text: string) {
    const { opencode } = await this.ready;
    const startedAt = Date.now();
    const inbox = await run(opencode.session.prompt({ sessionID, text } as never)).catch((error: unknown) => ({ error: asError(error) }));
    return { sessionID, promptMs: Date.now() - startedAt, inbox: plain(inbox), ...this.identity() };
  }

  /** The Location-scoped inventory (not a Session's instance). */
  async pluginList(directory?: string) {
    const { opencode } = await this.ready;
    const listed = await run(opencode.plugin.list((directory ? { location: { directory } } : {}) as never));
    return plain({ location: listed.location, plugins: listed.data.map((plugin) => ({ id: plugin.id, source: plugin.source, state: plugin.state })) });
  }

  /** Which Project instances this facet configured, and what their plugins' setup saw. */
  async projects() {
    return { manifest: projectState.manifest, configured: projectState.configured, setups: projectState.setups, status: projectState.status, ...this.identity() };
  }

  async turnStatus(sessionID: string) {
    const { opencode } = await this.ready;
    const [session, active, context] = await Promise.all([
      run(opencode.session.get({ sessionID } as never)),
      run(opencode.session.active()) as Promise<Record<string, unknown>>,
      run(opencode.session.context({ sessionID } as never)).catch((error: unknown) => ({ error: asError(error) })),
    ]);
    return plain({ session, active: active[sessionID] ?? null, context, ...this.identity() });
  }

  /** An in-flight RPC the supervisor can abort under. */
  async slow(ms: number) {
    const startedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { sleptMs: Date.now() - startedAt, ...this.identity() };
  }

  /** Memory headroom probe: retain `mb` more MiB of JS heap (doubles) in this isolate. */
  async ballast(mb: number, holdMs: number, kind: "heap" | "buffer" = "heap") {
    const store = (ballastGlobal.__facetBallast ??= []);
    for (let index = 0; index < mb; index++) {
      if (kind === "buffer") {
        store.push(new Uint8Array(1 << 20).fill(1) as unknown as number[]);
        continue;
      }
      const chunk = new Array<number>(131_072);
      for (let slot = 0; slot < chunk.length; slot++) chunk[slot] = slot + 0.5;
      store.push(chunk);
    }
    await new Promise((resolve) => setTimeout(resolve, holdMs));
    return { heldMb: store.length, ...this.identity() };
  }

  async releaseBallast() {
    const releasedMb = ballastGlobal.__facetBallast?.length ?? 0;
    ballastGlobal.__facetBallast = [];
    return { releasedMb, ...this.identity() };
  }

  async memory() {
    let booted: boolean | string = false;
    try {
      await this.ready;
      booted = true;
    } catch (error) {
      booted = asError(error);
    }
    return { booted, heldMb: ballastGlobal.__facetBallast?.length ?? 0, ...this.identity() };
  }

  /**
   * Load for headroom: `count` Sessions with one short turn each (spread over
   * `directories`, so each directory gets its own SDK instance), then wait for
   * every turn to finish.
   */
  async bulkTurns(count: number, directories: string[], waitMs: number) {
    const { opencode } = await this.ready;
    const startedAt = Date.now();
    let created = 0;
    const errors: string[] = [];
    for (let start = 0; start < count; start += 10) {
      await Promise.all(
        Array.from({ length: Math.min(10, count - start) }, async (_, offset) => {
          const index = start + offset;
          const directory = directories.length > 0 ? directories[index % directories.length] : undefined;
          try {
            const session = await run(opencode.session.create({ title: `load:${index}`, ...(directory ? { location: { directory } } : {}) } as never));
            await run(opencode.session.prompt({ sessionID: session.id, text: `load ${index}` } as never));
            created++;
          } catch (error) {
            errors.push(asError(error));
          }
        }),
      );
    }
    const createdMs = Date.now() - startedAt;
    const deadline = Date.now() + waitMs;
    let stillActive = 0;
    for (;;) {
      stillActive = Object.keys((await run(opencode.session.active())) as Record<string, unknown>).length;
      if (stillActive === 0 || Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const totalSessions = (await run(opencode.session.list())).data.length;
    return { created, errorCount: errors.length, errors: errors.slice(0, 3), createdMs, settledMs: Date.now() - startedAt, stillActive, totalSessions, ...this.identity() };
  }

  /** `GET /events`: OpenCode's live event stream as SSE, as the PWA would read it. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/events") return new Response("Not found", { status: 404 });
    const { opencode } = await this.ready;
    const encoder = new TextEncoder();
    const identity = this.identity();
    const stream = Stream.toReadableStream(
      Stream.concat(
        Stream.make(encoder.encode(`event: facet\ndata: ${JSON.stringify(identity)}\n\n`)),
        opencode.events.subscribe().pipe(Stream.map((event) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`))),
      ),
    );
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }
}

// Last statement of the bundle: everything above (including OpenCode) has evaluated.
probeGlobal.__brainModuleEvaluatedAt = Date.now();
