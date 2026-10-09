/**
 * THROWAWAY SPIKE — self-written OpenCode plugins via Worker Loader.
 *
 * This is deliberately a measurement harness, not product code. It keeps a
 * TypeScript plugin source revision in the Brain's Durable Object storage,
 * bundles it with an npm dependency at runtime, and runs it as a Dynamic
 * Worker. A native, precompiled OpenCode plugin registers one tool whose
 * execution crosses that boundary. See `SPIKE.md` for the experiment steps.
 */
import { DurableObject } from "cloudflare:workers";
import type { CreateWorkerOptions, Modules } from "@cloudflare/worker-bundler";
import type { create as createOpenCode } from "@opencode/sdk/workerd";
import type { Plugin as PromisePlugin } from "@opencode/plugin";

export { BrainSupervisor, FakeModel } from "./brain-supervisor";

const COMPATIBILITY_DATE = "2026-10-08";
const PLUGIN_PACKAGE = JSON.stringify({
  type: "module",
  dependencies: { "lodash-es": "4.17.21" },
});
const BRAIN_PACKAGE = JSON.stringify({
  type: "module",
  dependencies: { "@opencode/sdk": "2.0.25" },
});

const INITIAL_PLUGIN_SOURCE = `
import { WorkerEntrypoint } from "cloudflare:workers";
import { kebabCase } from "lodash-es";

export class Plugin extends WorkerEntrypoint {
  async execute(input) {
    const output = {
      pluginRevision: "initial",
      phrase: kebabCase(input.phrase),
      receivedAt: new Date().toISOString(),
    };
    await this.env.EVENT_SINK.fetch("https://bridge.internal/_spike/event", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(output),
    });
    return output;
  }
}
`;

// This source makes the primary architecture test explicit: a Dynamic Worker
// has no DurableObjectStorage, and a storage object must cross an RPC boundary
// before OpenCode can boot. The Worker Loader rejects unsupported bindings (or
// OpenCode rejects the async substitute); either result is recorded rather than
// hidden by a fake in-memory implementation.
const DYNAMIC_BRAIN_SOURCE = `
import { WorkerEntrypoint } from "cloudflare:workers";
import { create as createOpenCode } from "@opencode/sdk/workerd";

export class DynamicBrain extends WorkerEntrypoint {
  async boot() {
    const opencode = createOpenCode({ storage: this.env.BRAIN_STORAGE });
    await opencode;
    return { booted: true };
  }
}
`;

interface DynamicWorkerCode {
  mainModule: string;
  modules: Modules;
  compatibilityDate: string;
  globalOutbound: null;
  env?: Record<string, unknown>;
}

interface PluginEntrypoint {
  execute(input: { phrase: string }): Promise<PluginOutput>;
}

interface DynamicBrainEntrypoint {
  boot(): Promise<{ booted: boolean }>;
}

interface DynamicWorker {
  getEntrypoint(name?: string): PluginEntrypoint | DynamicBrainEntrypoint;
}

interface WorkerLoader {
  get(id: string, code: () => DynamicWorkerCode | Promise<DynamicWorkerCode>): DynamicWorker;
  load(code: DynamicWorkerCode): DynamicWorker;
}

export interface Env {
  BRAIN: DurableObjectNamespace;
  PLUGIN_SANDBOX: DurableObjectNamespace<PluginSandbox>;
  BRAIN_SUPERVISOR: DurableObjectNamespace;
  LOADER: WorkerLoader;
  /** Required outside local development before any Dynamic Worker is invoked. */
  SPIKE_TOKEN?: string;
}

const SANDBOX_PLUGIN_SOURCE = `
import { camelCase } from "lodash-es";

console.log(JSON.stringify({
  pluginRevision: "sandbox-initial",
  phrase: camelCase(process.argv[2]),
  receivedAt: new Date().toISOString(),
}));
`;

/**
 * Model C: the Brain calls this separate DO over its binding; this DO owns a
 * Bun container. The plugin source is retained in DO storage while the
 * container disk is deliberately disposable. This gives user code its native
 * TypeScript/npm process semantics, but every OpenCode hook would cross this
 * additional DO/container boundary.
 */
export class PluginSandbox extends DurableObject<Env> {
  async runNativePlugin(phrase: string) {
    const source = (await this.ctx.storage.get<string>("source")) ?? SANDBOX_PLUGIN_SOURCE;
    await this.ctx.storage.put("source", source);
    const container = this.ctx.container;
    if (!container) throw new Error("Container binding is unavailable for PluginSandbox");

    const coldStart = !container.running;
    const startedAt = Date.now();
    if (coldStart) container.start({ image: container.images.bun, enableInternet: true });

    // This spike enables egress solely to install the declared npm dependency.
    // A product runtime must instead broker registry and plugin egress.
    const plugin = btoa(source);
    const manifest = btoa(JSON.stringify({ type: "module", dependencies: { "lodash-es": "4.17.21" } }));
    const input = btoa(phrase);
    const command = [
      "set -eu",
      "mkdir -p /workspace/plugin",
      `echo ${manifest} | base64 -d > /workspace/plugin/package.json`,
      `echo ${plugin} | base64 -d > /workspace/plugin/plugin.ts`,
      "cd /workspace/plugin",
      "bun install --no-progress",
      `bun run plugin.ts \"$(echo ${input} | base64 -d)\"`,
    ].join(" && ");
    const process = await container.exec(["/bin/sh", "-lc", command]);
    const output = await process.output();
    return {
      model: "C",
      coldStart,
      elapsedMs: Date.now() - startedAt,
      exitCode: output.exitCode,
      stdout: new TextDecoder().decode(output.stdout),
      stderr: new TextDecoder().decode(output.stderr),
      source: "Durable Object storage",
      runtime: "Bun container with native TypeScript and npm",
    };
  }

  async destroyPluginRuntime() {
    const container = this.ctx.container;
    if (!container) throw new Error("Container binding is unavailable for PluginSandbox");
    await container.destroy();
    return { destroyed: true, sourceRetainedIn: "Durable Object storage" };
  }
}

interface PluginRevision {
  source: string;
  loaderId: string;
  createdAt: string;
}

interface CompiledPlugin {
  loaderId: string;
  code: DynamicWorkerCode;
  bundleMs: number;
  bundleBytes: number;
  warnings: string[];
}

interface PluginOutput {
  pluginRevision: string;
  phrase: string;
  receivedAt: string;
}

interface Measurement {
  at: string;
  revision: string;
  bundleMs: number;
  bundleBytes: number;
  activationAndExecutionMs: number;
  callbackObserved: boolean;
  warnings: string[];
}

type OpenCode = Awaited<ReturnType<typeof createOpenCode>>;

async function bundleWorker(options: CreateWorkerOptions) {
  // Both OpenCode and worker-bundler are deliberately loaded on first use. The
  // Dynamic Worker experiment must not make the small routing Worker exceed
  // Cloudflare's module-evaluation startup CPU limit before a Brain is needed.
  const { createWorker } = await import("@cloudflare/worker-bundler");
  return createWorker(options);
}

function asError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function contentHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function requestBody(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json();
  if (!isRecord(body)) throw new Error("Expected a JSON object");
  return body;
}

function pluginBridge(define: typeof PromisePlugin.define, run: (phrase: string) => Promise<PluginOutput>) {
  return define({
    id: "worker-loader-plugin-bridge",
    async setup(ctx) {
      await ctx.tool.transform((editor) =>
        editor.add({
          name: "worker_loader_plugin",
          description: "Run the currently active Worker Loader plugin revision.",
          input: {
            type: "object",
            properties: { phrase: { type: "string" } },
            required: ["phrase"],
            additionalProperties: false,
          },
          output: {
            type: "object",
            properties: {
              pluginRevision: { type: "string" },
              phrase: { type: "string" },
              receivedAt: { type: "string" },
            },
            required: ["pluginRevision", "phrase", "receivedAt"],
            additionalProperties: false,
          },
          options: { codemode: false },
          async execute(input) {
            if (!isRecord(input) || typeof input.phrase !== "string") throw new Error("phrase must be a string");
            const output = await run(input.phrase);
            return { output, content: JSON.stringify(output) };
          },
        }),
      );
    },
  });
}

export class Brain {
  private readonly opencode: Promise<OpenCode>;
  private readonly bridgeRegistration: Promise<void>;
  private compiledPlugin?: CompiledPlugin;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    // The workerd profile stores OpenCode's SQLite database in DO storage and
    // keeps persisted events enabled for eviction recovery.
    this.opencode = import("@opencode/sdk/workerd").then(({ create }) => create({ storage: state.storage }));
    this.bridgeRegistration = Promise.all([this.opencode, import("@opencode/plugin")]).then(([opencode, { Plugin }]) =>
      opencode.plugin(pluginBridge(Plugin.define, (phrase) => this.invokeRemotePlugin(phrase))),
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      const startedAt = Date.now();
      await this.opencode;
      return json({
        brain: "ready",
        openCodeWorkerdBootMs: Date.now() - startedAt,
        transport: "Namespace Node SDK probe runs outside workerd",
      });
    }

    if (request.method === "POST" && url.pathname === "/_spike/event") {
      await this.state.storage.put("plugin.lastCallback", await request.json());
      return new Response(null, { status: 204 });
    }

    try {
      if (request.method === "GET" && url.pathname === "/spike/status") return this.status();
      if (request.method === "POST" && url.pathname === "/spike/run") {
        const body = await requestBody(request);
        const phrase = typeof body.phrase === "string" ? body.phrase : "Plugin hot load";
        return json(await this.run(phrase));
      }
      if (request.method === "POST" && url.pathname === "/spike/revision") {
        const body = await requestBody(request);
        if (typeof body.source !== "string") return json({ error: "source must be a string" }, 400);
        return json(await this.activateRevision(body.source));
      }
      if (request.method === "POST" && url.pathname === "/spike/rollback") return json(await this.rollback());
      if (request.method === "POST" && url.pathname === "/spike/forget-cache") {
        this.compiledPlugin = undefined;
        return json({ cache: "cleared", note: "Next run recompiles from durable source, like a DO wake." });
      }
      if (request.method === "POST" && url.pathname === "/spike/dynamic-brain") return json(await this.probeDynamicBrain());
      if (request.method === "POST" && url.pathname === "/spike/sandbox") {
        const body = await requestBody(request);
        const phrase = typeof body.phrase === "string" ? body.phrase : "Sandbox plugin hot load";
        return json(await this.env.PLUGIN_SANDBOX.getByName("spike-user").runNativePlugin(phrase));
      }
      if (request.method === "POST" && url.pathname === "/spike/sandbox/destroy") {
        return json(await this.env.PLUGIN_SANDBOX.getByName("spike-user").destroyPluginRuntime());
      }
    } catch (error) {
      return json({ error: asError(error) }, 500);
    }

    return new Response("Not found", { status: 404 });
  }

  private async status(): Promise<Response> {
    const revision = await this.currentRevision();
    return json({
      revision: this.publicRevision(revision),
      bridgeRegistration: await this.bridgeStatus(),
      lastMeasurement: await this.state.storage.get<Measurement>("plugin.lastMeasurement"),
      lastCallback: await this.state.storage.get<unknown>("plugin.lastCallback"),
      cachedBundle: this.compiledPlugin?.loaderId === revision.loaderId,
      storage: "Durable Object storage",
      artifacts: "not configured: Artifact access is closed beta",
    });
  }

  private async bridgeStatus(): Promise<"registered" | { error: string }> {
    try {
      await this.bridgeRegistration;
      return "registered";
    } catch (error) {
      return { error: asError(error) };
    }
  }

  private async run(phrase: string): Promise<{ output: PluginOutput; measurement: Measurement }> {
    await this.bridgeRegistration;
    const startedAt = Date.now();
    const output = await this.invokeRemotePlugin(phrase);
    const revision = await this.currentRevision();
    const compiled = await this.compile(revision);
    const callback = await this.state.storage.get<PluginOutput>("plugin.lastCallback");
    const measurement: Measurement = {
      at: new Date().toISOString(),
      revision: revision.loaderId,
      bundleMs: compiled.bundleMs,
      bundleBytes: compiled.bundleBytes,
      activationAndExecutionMs: Date.now() - startedAt,
      callbackObserved: callback?.receivedAt === output.receivedAt,
      warnings: compiled.warnings,
    };
    await this.state.storage.put("plugin.lastMeasurement", measurement);
    return { output, measurement };
  }

  private async invokeRemotePlugin(phrase: string): Promise<PluginOutput> {
    const revision = await this.currentRevision();
    const compiled = await this.compile(revision);
    const worker = this.env.LOADER.get(revision.loaderId, () => ({
      ...compiled.code,
      // Deliberately only this spike callback is reachable from generated code.
      // A product bridge must use a narrower exported capability rather than a
      // DO stub (see the Worker Loader bindings documentation).
      env: { EVENT_SINK: this.env.BRAIN.get(this.state.id) },
    }));
    return (worker.getEntrypoint("Plugin") as PluginEntrypoint).execute({ phrase });
  }

  private async compile(revision: PluginRevision): Promise<CompiledPlugin> {
    if (this.compiledPlugin?.loaderId === revision.loaderId) return this.compiledPlugin;

    const startedAt = Date.now();
    const result = await bundleWorker({
      files: { "src/plugin.ts": revision.source, "package.json": PLUGIN_PACKAGE },
      entryPoint: "src/plugin.ts",
      bundle: true,
    });
    const bundleBytes = Object.values(result.modules).reduce((total, module) => {
      const source = typeof module === "string" ? module : module.js ?? module.cjs ?? module.text ?? "";
      return total + source.length;
    }, 0);
    const compiled = {
      loaderId: revision.loaderId,
      code: {
        mainModule: result.mainModule,
        modules: result.modules,
        compatibilityDate: COMPATIBILITY_DATE,
        globalOutbound: null,
      },
      bundleMs: Date.now() - startedAt,
      bundleBytes,
      warnings: result.warnings ?? [],
    };
    this.compiledPlugin = compiled;
    return compiled;
  }

  private async currentRevision(): Promise<PluginRevision> {
    const existing = await this.state.storage.get<PluginRevision>("plugin.current");
    if (existing) return existing;
    const revision = await this.revisionFor(INITIAL_PLUGIN_SOURCE);
    await this.state.storage.put("plugin.current", revision);
    return revision;
  }

  private async revisionFor(source: string): Promise<PluginRevision> {
    const hash = await contentHash(`${source}\n${PLUGIN_PACKAGE}\n${COMPATIBILITY_DATE}`);
    return { source, loaderId: `spike-user:${hash}`, createdAt: new Date().toISOString() };
  }

  private publicRevision(revision: PluginRevision) {
    return { loaderId: revision.loaderId, createdAt: revision.createdAt, sourceBytes: revision.source.length };
  }

  private async activateRevision(source: string) {
    if (source.length > 100_000) throw new Error("Spike limits plugin source to 100 KB");
    const candidate = await this.revisionFor(source);
    const previous = await this.currentRevision();

    // Compile and execute before recording the revision. A bad source therefore
    // leaves the known-good Dynamic Worker active and makes rollback trivial.
    this.compiledPlugin = undefined;
    try {
      await this.invokeCandidate(candidate, "Health check");
    } catch (error) {
      this.compiledPlugin = undefined;
      return { activated: false, kept: this.publicRevision(previous), error: asError(error) };
    }

    await this.state.storage.put("plugin.previous", previous);
    await this.state.storage.put("plugin.current", candidate);
    this.compiledPlugin = undefined;
    return { activated: true, revision: this.publicRevision(candidate) };
  }

  private async invokeCandidate(revision: PluginRevision, phrase: string): Promise<PluginOutput> {
    const compiled = await this.compile(revision);
    const worker = this.env.LOADER.get(revision.loaderId, () => ({
      ...compiled.code,
      env: { EVENT_SINK: this.env.BRAIN.get(this.state.id) },
    }));
    return (worker.getEntrypoint("Plugin") as PluginEntrypoint).execute({ phrase });
  }

  private async rollback() {
    const previous = await this.state.storage.get<PluginRevision>("plugin.previous");
    if (!previous) return { rolledBack: false, reason: "No previous healthy revision" };
    const current = await this.currentRevision();
    await this.state.storage.put("plugin.current", previous);
    await this.state.storage.put("plugin.previous", current);
    this.compiledPlugin = undefined;
    return { rolledBack: true, revision: this.publicRevision(previous) };
  }

  private async probeDynamicBrain() {
    const startedAt = Date.now();
    try {
      const result = await bundleWorker({
        files: { "src/dynamic-brain.ts": DYNAMIC_BRAIN_SOURCE, "package.json": BRAIN_PACKAGE },
        entryPoint: "src/dynamic-brain.ts",
        bundle: true,
      });
      const worker = this.env.LOADER.load({
        mainModule: result.mainModule,
        modules: result.modules,
        compatibilityDate: COMPATIBILITY_DATE,
        globalOutbound: null,
        // This is intentionally the primary model's make-or-break test.
        env: { BRAIN_STORAGE: this.state.storage as unknown },
      });
      const output = await (worker.getEntrypoint("DynamicBrain") as DynamicBrainEntrypoint).boot();
      return { model: "A", viable: true, output, elapsedMs: Date.now() - startedAt };
    } catch (error) {
      return {
        model: "A",
        viable: false,
        elapsedMs: Date.now() - startedAt,
        error: asError(error),
        interpretation: "A Dynamic Worker cannot use the Brain's synchronous Durable Object storage through this binding. Dynamic DO Facets are a separate-storage alternative, not the Brain's storage.",
      };
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // Authentication belongs at the stateless edge. A Durable Object may stay
    // alive across a secret deployment and therefore retain its previous Env.
    // It is private behind this binding, so it must not independently validate
    // a mutable edge secret.
    if (
      url.pathname !== "/health" &&
      env.SPIKE_TOKEN !== undefined &&
      request.headers.get("authorization") !== `Bearer ${env.SPIKE_TOKEN}`
    ) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (url.pathname.startsWith("/spike/facet")) {
      const supervisor = env.BRAIN_SUPERVISOR.get(env.BRAIN_SUPERVISOR.idFromName("spike-user"));
      return supervisor.fetch(new Request(`https://brain.internal${url.pathname}${url.search}`, request));
    }
    const id = env.BRAIN.idFromName("spike-user-v2");
    return env.BRAIN.get(id).fetch(new Request(`https://brain.internal${url.pathname}${url.search}`, request));
  },
};
