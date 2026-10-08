/**
 * THROWAWAY SPIKE — supervisor for the Brain-as-Facet model.
 *
 * The supervisor and the facet are one Durable Object: Cloudflare stores the
 * supervisor's SQLite and the facet's SQLite together. The supervisor only
 * keeps plugin revisions and chooses which code the facet runs; OpenCode and
 * the agent-written plugin run together inside the facet.
 */
import { DurableObject } from "cloudflare:workers";
import type { Modules } from "@cloudflare/worker-bundler";
// Built by `pnpm build:facet` from src/brain-facet.ts.
import FACET_SOURCE from "./generated/brain-facet.txt";

const COMPATIBILITY_DATE = "2026-10-08";
const PLUGIN_PACKAGE = JSON.stringify({ type: "module", dependencies: { "lodash-es": "4.17.21" } });

/**
 * A plain, vanilla OpenCode Promise plugin. Nothing here is bridge-shaped: it
 * receives OpenCode's real plugin context, edits the live tool registry,
 * registers a session hook, and lists the result.
 */
export const INITIAL_FACET_PLUGIN = `
import { kebabCase } from "lodash-es";

export default {
  id: "agent-native-plugin",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "agent_native_tool",
        description: "Agent-written native tool (revision v1).",
        input: {
          type: "object",
          properties: { phrase: { type: "string" } },
          required: ["phrase"],
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute(input) {
          const output = kebabCase(input.phrase);
          return { output, content: output };
        },
      });
    });
    await ctx.session.hook("context", (event) => {
      event.options.temperature = 0.1;
    });
    const tools = await ctx.tool.list();
    const tool = tools.find((candidate) => candidate.id === "agent_native_tool");
    let toolOutput;
    let toolError;
    try {
      toolOutput = await tool.execute(
        { phrase: "Native plugin in the Brain" },
        { signal: new AbortController().signal, progress: async () => {} },
      );
    } catch (error) {
      toolError = String(error);
    }
    globalThis.__agentPluginProbe = {
      revision: "v1",
      setupAt: new Date().toISOString(),
      tools: tools.map((candidate) => candidate.id),
      hookRegistered: true,
      isolateMarker: globalThis.__brainIsolateMarker,
      toolOutput,
      toolError,
    };
  },
};
`;

interface WorkerCode {
  mainModule: string;
  modules: Modules;
  compatibilityDate: string;
  compatibilityFlags?: string[];
  globalOutbound: null;
}

interface WorkerLoader {
  get(id: string, code: () => WorkerCode | Promise<WorkerCode>): {
    getDurableObjectClass(name: string): DurableObjectClass;
  };
}

interface FacetBrain {
  probe(): Promise<{ booted: boolean; plugin?: unknown; sameIsolate?: boolean; error?: string }>;
  writeState(label: string): Promise<unknown>;
  readState(): Promise<unknown>;
  scheduleAlarm(): Promise<unknown>;
  alarmStatus(): Promise<unknown>;
}

interface Facets {
  get(name: string, options: () => Promise<{ class: DurableObjectClass }>): FacetBrain;
  abort(name: string, reason: unknown): void;
}

interface SupervisorEnv {
  LOADER: WorkerLoader;
}

interface PluginRevision {
  hash: string;
  pluginJs: string;
  sourceBytes: number;
  bundleBytes: number;
  bundleMs: number;
}

const FACET = "brain";

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function asError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function moduleText(module: Modules[string]): string {
  if (typeof module === "string") return module;
  return module.js ?? module.cjs ?? module.text ?? "";
}

export class BrainSupervisor extends DurableObject<SupervisorEnv> {
  private facetHash?: Promise<string>;

  private get facets(): Facets {
    return (this.ctx as unknown as { facets: Facets }).facets;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = url.pathname.replace(/^\/spike\/facet/, "");
    try {
      if (request.method === "GET" && route === "/probe") return Response.json(await this.timed(() => this.brain().probe()));
      if (request.method === "POST" && route === "/plugin") {
        const body = (await request.json()) as { source?: unknown };
        if (typeof body.source !== "string") return Response.json({ error: "source must be a string" }, { status: 400 });
        return Response.json(await this.activate(body.source));
      }
      if (request.method === "POST" && route === "/abort") {
        // Same code, fresh isolate: the closest controllable stand-in for eviction.
        this.facets.abort(FACET, new Error("spike: simulated eviction"));
        return Response.json(await this.timed(() => this.brain().probe()));
      }
      if (request.method === "POST" && route === "/state") {
        const body = (await request.json()) as { label?: unknown };
        return Response.json(await this.brain().writeState(String(body.label ?? "unlabelled")));
      }
      if (request.method === "GET" && route === "/state") return Response.json(await this.brain().readState());
      if (request.method === "POST" && route === "/alarm") return Response.json(await this.brain().scheduleAlarm());
      if (request.method === "GET" && route === "/alarm") return Response.json(await this.brain().alarmStatus());
      if (request.method === "GET" && route === "/revision") {
        const current = this.ctx.storage.kv.get<PluginRevision>("revision.current");
        const previous = this.ctx.storage.kv.get<PluginRevision>("revision.previous");
        return Response.json({ current: current && this.publicRevision(current), previous: previous && this.publicRevision(previous) });
      }
    } catch (error) {
      return Response.json({ error: asError(error) }, { status: 500 });
    }
    return new Response("Not found", { status: 404 });
  }

  private async timed<T>(call: () => Promise<T>) {
    const startedAt = Date.now();
    const result = await call();
    return { elapsedMs: Date.now() - startedAt, result };
  }

  private brain(): FacetBrain {
    return this.facets.get(FACET, async () => {
      const revision = await this.currentRevision();
      const facetHash = await this.getFacetHash();
      const worker = this.env.LOADER.get(`spike-user:brain:${facetHash.slice(0, 16)}:${revision.hash.slice(0, 16)}`, () => ({
        mainModule: "brain.js",
        modules: { "brain.js": FACET_SOURCE, "plugin.js": revision.pluginJs },
        compatibilityDate: COMPATIBILITY_DATE,
        // OpenCode's workerd bundle imports Node built-ins (`path`, `fs`, ...).
        compatibilityFlags: ["nodejs_compat"],
        globalOutbound: null,
      }));
      return { class: worker.getDurableObjectClass("Brain") };
    });
  }

  private getFacetHash(): Promise<string> {
    this.facetHash ??= sha256(FACET_SOURCE);
    return this.facetHash;
  }

  private async currentRevision(): Promise<PluginRevision> {
    const existing = this.ctx.storage.kv.get<PluginRevision>("revision.current");
    if (existing) return existing;
    const revision = await this.bundle(INITIAL_FACET_PLUGIN);
    this.ctx.storage.kv.put("revision.current", revision);
    return revision;
  }

  private async bundle(source: string): Promise<PluginRevision> {
    const startedAt = Date.now();
    const { createWorker } = await import("@cloudflare/worker-bundler");
    const result = await createWorker({
      files: { "src/plugin.js": source, "package.json": PLUGIN_PACKAGE },
      entryPoint: "src/plugin.js",
      bundle: true,
    });
    const main = result.modules[result.mainModule];
    if (main === undefined) throw new Error("Bundler produced no main module");
    const pluginJs = moduleText(main);
    return {
      hash: await sha256(pluginJs),
      pluginJs,
      sourceBytes: source.length,
      bundleBytes: pluginJs.length,
      bundleMs: Date.now() - startedAt,
    };
  }

  private publicRevision(revision: PluginRevision) {
    const { pluginJs: _pluginJs, ...rest } = revision;
    return rest;
  }

  /**
   * Bundle, swap, and health-check. The facet's SQLite is never touched; only
   * the code that runs against it changes. A candidate that fails to boot or
   * whose plugin never finishes setup is rolled back to the previous revision.
   */
  private async activate(source: string) {
    const previous = await this.currentRevision();
    let candidate: PluginRevision;
    try {
      candidate = await this.bundle(source);
    } catch (error) {
      return { activated: false, stage: "bundle", error: asError(error), kept: this.publicRevision(previous) };
    }

    this.ctx.storage.kv.put("revision.current", candidate);
    this.facets.abort(FACET, new Error("spike: plugin revision changed"));
    const swap = await this.timed(() => this.brain().probe()).catch((error: unknown) => ({
      elapsedMs: -1,
      result: { booted: false, error: asError(error) } as Awaited<ReturnType<FacetBrain["probe"]>>,
    }));

    if (swap.result.booted && swap.result.plugin) {
      this.ctx.storage.kv.put("revision.previous", previous);
      return { activated: true, revision: this.publicRevision(candidate), swap };
    }

    this.ctx.storage.kv.put("revision.current", previous);
    this.facets.abort(FACET, new Error("spike: rolling back failed plugin revision"));
    const restored = await this.timed(() => this.brain().probe());
    return { activated: false, stage: "health-check", failed: swap, restored, kept: this.publicRevision(previous) };
  }
}
