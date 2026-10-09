/**
 * THROWAWAY SPIKE — supervisor for the Brain-as-Facet model.
 *
 * The supervisor and the facet are one Durable Object: Cloudflare stores the
 * supervisor's SQLite and the facet's SQLite together. The supervisor keeps
 * plugin revisions, chooses which code the facet runs, owns client-facing
 * streams across swaps, and serves a fake model provider to the facet.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import type { Modules } from "@cloudflare/worker-bundler";
// Built by `pnpm build:facet` from src/brain-facet.ts. `FACET_TEXT` is null when
// FACET_SOURCE=asset: the text then lives in Static Assets, not in this isolate.
import { FACET_META, FACET_TEXT } from "./generated/facet-source";
// Built by `scripts/gen-runtime-modules.mjs`: one re-export shim per shared specifier.
import RUNTIME_SHIMS from "./generated/runtime-shims.json";

/**
 * Memory headroom probes. One id per isolate (module evaluation): Durable
 * Objects that report the same id share an isolate and its memory limit.
 * Ballast is plain JS heap (1 MiB of doubles per array), retained on globalThis.
 */
const isolateGlobal = globalThis as typeof globalThis & { __isolateId?: string; __isolateBornAt?: number; __ballast?: number[][]; __facetFetches?: Array<{ at: number; ms: number }> };
const isolateId = () => {
  isolateGlobal.__isolateBornAt ??= Date.now();
  return (isolateGlobal.__isolateId ??= crypto.randomUUID());
};
const ballastStore = () => (isolateGlobal.__ballast ??= []);
const facetFetches = () => (isolateGlobal.__facetFetches ??= []);

export async function addBallast(mb: number, holdMs: number, kind: "heap" | "buffer" = "heap") {
  const store = ballastStore();
  for (let index = 0; index < mb; index++) {
    if (kind === "buffer") {
      // Off-heap (ArrayBuffer backing store), touched so the pages are committed.
      store.push(new Uint8Array(1 << 20).fill(1) as unknown as number[]);
      continue;
    }
    const chunk = new Array<number>(131_072);
    for (let slot = 0; slot < chunk.length; slot++) chunk[slot] = slot + 0.5;
    store.push(chunk);
  }
  // Let a periodic limit check run while the ballast is held.
  await new Promise((resolve) => setTimeout(resolve, holdMs));
  return { heldMb: store.length, isolateId: isolateId(), isolateBornAt: isolateGlobal.__isolateBornAt };
}

export function releaseBallast() {
  const heldMb = ballastStore().length;
  isolateGlobal.__ballast = [];
  return { releasedMb: heldMb, isolateId: isolateId() };
}

export function isolateReport() {
  return { isolateId: isolateId(), isolateBornAt: isolateGlobal.__isolateBornAt, heldMb: ballastStore().length };
}

const COMPATIBILITY_DATE = "2026-10-08";
const PLUGIN_DEPENDENCIES = { "lodash-es": "4.17.21" };
/** Pinned to the Brain's own version, for the private-copy control only. */
const PRIVATE_EFFECT = "4.0.0-rc.112";
const SHIMS: Record<string, string> = (RUNTIME_SHIMS as { shims: Record<string, string> }).shims;
/** The packages the Brain provides to plugins, as in vanilla's Bun runtime modules. */
const SHARED_PACKAGES = ["effect", "@opencode/plugin"];
const isShared = (specifier: string) => SHARED_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
const SUPERVISOR_NAME = "spike-user";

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
    globalThis.__agentPluginProbe = {
      revision: "v1",
      setupAt: new Date().toISOString(),
      isolateMarker: globalThis.__brainIsolateMarker,
    };
  },
};
`;

interface WorkerCode {
  mainModule: string;
  modules: Modules;
  compatibilityDate: string;
  compatibilityFlags?: string[];
  globalOutbound: Fetcher | null;
}

/**
 * A Project plugin as it would sit in a repo's `.opencode/plugins/`. Every
 * Project uses the same plugin id on purpose: Projects are separate repos, and
 * their plugins only meet inside one OpenCode instance per User.
 */
export const PROJECT_PLUGIN_TEMPLATE = `
import { snakeCase } from "lodash-es";

export default {
  id: "project-plugin",
  async setup(ctx) {
    const project = "__DIR__";
    if (__THROWS__) throw new Error("project plugin setup failed for " + project);
    if (__HANGS__) await new Promise(() => {});
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "project___SLUG___tool",
        description: "Project tool for " + project + " (revision __REV__).",
        input: { type: "object", properties: { phrase: { type: "string" } }, required: ["phrase"], additionalProperties: false },
        options: { codemode: false },
        async execute(input) {
          const output = snakeCase(input.phrase);
          return { output, content: output };
        },
      });
      if (__REMOVE_WEBFETCH__) editor.remove("webfetch");
    });
    globalThis.__projectState?.setups.push({ project, revision: "__REV__", at: Date.now(), facet: String(globalThis.__brainIsolateMarker).slice(0, 8) });
  },
};
`;

const slugOf = (directory: string) => directory.replace(/^\/+/, "").replace(/[^a-z0-9]+/gi, "-").toLowerCase();

function projectSource(directory: string, revision: string, options: { throws?: boolean; hangs?: boolean; removeWebfetch?: boolean } = {}) {
  return PROJECT_PLUGIN_TEMPLATE.replaceAll("__DIR__", directory)
    .replaceAll("__SLUG__", slugOf(directory).replace(/-/g, "_"))
    .replaceAll("__REV__", revision)
    .replaceAll("__THROWS__", String(options.throws === true))
    .replaceAll("__HANGS__", String(options.hangs === true))
    .replaceAll("__REMOVE_WEBFETCH__", String(options.removeWebfetch === true));
}

type ProjectLayout = "modules" | "combined";

interface ProjectsBody {
  layout?: ProjectLayout;
  /** Drop every existing Project plugin first. */
  replace?: boolean;
  /** Explicit sources by Project directory; `null` removes that Project's plugin. */
  set?: Record<string, string | null>;
  /** Generate sources from `PROJECT_PLUGIN_TEMPLATE`. */
  template?: { dirs: string[]; rev: string; throws?: boolean; hangs?: boolean; removeWebfetch?: boolean };
  /** Close OpenCode before the abort (default true). */
  graceful?: boolean;
  /** `modules` layout: bundle changed Projects concurrently, one bundler DO each. */
  parallel?: boolean;
}

interface ProjectSource {
  source: string;
  sourceHash: string;
}

interface ProjectSet {
  layout: ProjectLayout;
  /** Project directory -> plugin source, as read from each Project's repo. */
  sources: Record<string, ProjectSource>;
  /** `modules`: one bundle per Project, keyed by directory. */
  modules?: Record<string, PluginRevision>;
  /** `combined`: one bundle for every Project's plugin. */
  combined?: PluginRevision;
  /** Hash of the whole Project module set, part of the Loader ID. */
  hash: string;
}

interface WorkerStub {
  getDurableObjectClass(name: string): DurableObjectClass;
  getEntrypoint(name?: string): Fetcher & { ping(): Promise<{ isolateId?: string; evaluatedAt?: number }> };
}

interface WorkerLoader {
  get(id: string, code: () => WorkerCode | Promise<WorkerCode>): WorkerStub;
}

type Activation = Record<string, unknown> & { booted: boolean; agentPlugin?: { state: { status: string; error?: string } } | null };

interface FacetBrain extends Fetcher {
  activation(): Promise<Activation>;
  probe(): Promise<Record<string, unknown>>;
  writeState(label: string): Promise<unknown>;
  readState(): Promise<unknown>;
  startTurn(text: string, directory?: string, metadata?: Record<string, string>): Promise<{ sessionID: string } & Record<string, unknown>>;
  promptAgain(sessionID: string, text: string): Promise<Record<string, unknown>>;
  pluginList(directory?: string): Promise<unknown>;
  projects(): Promise<Record<string, unknown>>;
  turnStatus(sessionID: string): Promise<unknown>;
  slow(ms: number): Promise<unknown>;
  shutdown(): Promise<Record<string, unknown>>;
  interruptTurn(sessionID: string): Promise<unknown>;
  ballast(mb: number, holdMs: number, kind?: "heap" | "buffer"): Promise<Record<string, unknown>>;
  releaseBallast(): Promise<Record<string, unknown>>;
  memory(): Promise<Record<string, unknown>>;
  bulkTurns(count: number, directories: string[], waitMs: number): Promise<Record<string, unknown>>;
}

interface Facets {
  get(name: string, options: () => Promise<{ class: DurableObjectClass }>): FacetBrain;
  abort(name: string, reason: unknown): void;
}

interface SupervisorEnv {
  LOADER: WorkerLoader;
  BRAIN_SUPERVISOR: DurableObjectNamespace<BrainSupervisor>;
  PLUGIN_BUNDLER?: DurableObjectNamespace<PluginBundler>;
  /** Static Assets; holds `brain-facet.js` when FACET_SOURCE=asset. */
  ASSETS?: Fetcher;
}

interface BundleOptions {
  /** Resolve `effect` and `@opencode/plugin` to the Brain's instances (default), or bundle private copies. */
  shared: boolean;
  /** Version of the private `effect` copy when `shared` is false (default: the Brain's own). */
  effectVersion?: string;
}

interface PluginRevision {
  hash: string;
  pluginJs: string;
  shared?: boolean;
  /** Shared specifiers the plugin imports; the Loader adds a shim module for each. */
  runtimeImports?: string[];
  sourceBytes: number;
  bundleBytes: number;
  bundleMs: number;
}

interface ModelScript {
  chunks: number;
  delayMs: number;
  /** If set, the first model step of a turn calls this tool; the next step answers in text. */
  tool?: string;
  toolArgs?: string;
}

interface PluginEvent {
  at: number;
  revision?: string;
  kind: string;
  detail?: unknown;
}

interface ModelRequestLog {
  seq: number;
  at: number;
  path: string;
  messages?: number;
  lastUser?: string;
  /** Tool names OpenCode offered the model: which plugins applied to this Session. */
  tools?: string[];
  outcome?: string;
  endedAt?: number;
  chunksSent?: number;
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fake OpenAI-compatible model, wired in as the facet's `globalOutbound`. It
 * streams `chunks` words, `delayMs` apart, so a turn is reliably in progress
 * when the supervisor swaps. Every request and how its stream ended is logged
 * in the supervisor.
 */
export class FakeModel extends WorkerEntrypoint<SupervisorEnv> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const supervisor = this.env.BRAIN_SUPERVISOR.get(this.env.BRAIN_SUPERVISOR.idFromName(SUPERVISOR_NAME));
    if (url.pathname === "/plugin-event") {
      // The probe plugin reports its lifecycle (acquire, ticks, finalizers, interrupts) here.
      await supervisor.pluginEvent((await request.json()) as Omit<PluginEvent, "at">);
      return new Response("ok");
    }
    const body = request.method === "POST" ? ((await request.json().catch(() => ({}))) as { messages?: Array<{ role: string; content: unknown }>; tools?: Array<{ function?: { name?: string } }> }) : {};
    const lastUser = body.messages?.filter((message) => message.role === "user").at(-1)?.content;
    const { seq, script } = await supervisor.modelRequest({
      path: url.pathname,
      messages: body.messages?.length,
      lastUser: typeof lastUser === "string" ? lastUser.slice(0, 80) : JSON.stringify(lastUser)?.slice(0, 80),
      ...(body.tools ? { tools: body.tools.map((tool) => tool.function?.name ?? "?").sort() } : {}),
    });
    if (!url.pathname.endsWith("/chat/completions")) {
      await supervisor.modelDone(seq, "not-found", 0);
      return new Response("not found", { status: 404 });
    }
    const encoder = new TextEncoder();
    let sent = 0;
    let cancelled = false;
    const chunk = (delta: Record<string, unknown>, finish: string | null, extra: Record<string, unknown> = {}) =>
      encoder.encode(
        `data: ${JSON.stringify({ id: `fake-${seq}`, object: "chat.completion.chunk", created: 0, model: "slow", choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`,
      );
    const callTool = script.tool !== undefined && !body.messages?.some((message) => message.role === "tool");
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          if (callTool) {
            controller.enqueue(
              chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_${seq}`, type: "function", function: { name: script.tool, arguments: script.toolArgs ?? "{}" } }] }, null),
            );
            controller.enqueue(chunk({}, "tool_calls", { usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            await supervisor.modelDone(seq, `tool-call: ${script.tool}`, 0);
            return;
          }
          controller.enqueue(chunk({ role: "assistant", content: "" }, null));
          for (let index = 0; index < script.chunks; index++) {
            await sleep(script.delayMs);
            if (cancelled) return;
            controller.enqueue(chunk({ content: `word${index} ` }, null));
            sent++;
          }
          controller.enqueue(chunk({}, "stop", { usage: { prompt_tokens: 10, completion_tokens: script.chunks, total_tokens: 10 + script.chunks } }));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          await supervisor.modelDone(seq, "completed", sent);
        } catch (error) {
          await supervisor.modelDone(seq, `errored: ${asError(error)}`, sent);
        }
      },
      async cancel(reason) {
        cancelled = true;
        await supervisor.modelDone(seq, `cancelled: ${String(reason)}`, sent);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }
}

/** Bare specifiers a bundled module still imports (esbuild leaves externals as plain import statements). */
function externalImports(js: string): string[] {
  const found = new Set<string>();
  // Line-anchored, so example imports inside a library's doc comments don't count.
  for (const match of js.matchAll(/^(?:import|export)\s*(?:[^'"()]*?\sfrom\s*)?["']([^"'./][^"']*)["']|^[^*/\n]*\bimport\(\s*["']([^"'./][^"']*)["']\s*\)/gm)) {
    const specifier = match[1] ?? match[2];
    if (specifier && !specifier.startsWith("cloudflare:") && !specifier.startsWith("node:")) found.add(specifier);
  }
  return [...found].sort();
}

async function bundlePlugin(source: string, options: BundleOptions = { shared: true }): Promise<PluginRevision> {
  return bundleFiles({ "src/plugin.js": source }, "src/plugin.js", options);
}

/**
 * One bundle for every Project's plugin: a synthetic entry imports each
 * Project's source and exports them by directory, so shared npm dependencies
 * are bundled once.
 */
async function bundleCombined(sources: Record<string, string>): Promise<PluginRevision> {
  const directories = Object.keys(sources).sort();
  const files: Record<string, string> = {};
  directories.forEach((directory, index) => (files[`src/projects/p${index}.js`] = sources[directory]!));
  files["src/projects.js"] =
    directories.map((_, index) => `import p${index} from "./projects/p${index}.js";`).join("\n") +
    `\nexport default {\n${directories.map((directory, index) => `  ${JSON.stringify(directory)}: p${index},`).join("\n")}\n};\n`;
  return bundleFiles(files, "src/projects.js", { shared: true });
}

async function bundleFiles(sourceFiles: Record<string, string>, entryPoint: string, options: BundleOptions = { shared: true }): Promise<PluginRevision> {
  const startedAt = Date.now();
  const { createWorker } = await import("@cloudflare/worker-bundler");
  const dependencies = options.shared ? PLUGIN_DEPENDENCIES : { ...PLUGIN_DEPENDENCIES, effect: options.effectVersion ?? PRIVATE_EFFECT };
  const result = await createWorker({
    files: { ...sourceFiles, "package.json": JSON.stringify({ type: "module", dependencies }) },
    entryPoint,
    bundle: true,
    externals: options.shared ? SHARED_PACKAGES : [],
  });
  const main = result.modules[result.mainModule];
  if (main === undefined) throw new Error("Bundler produced no main module");
  const pluginJs = moduleText(main);
  const imports = externalImports(pluginJs);
  // Vanilla refuses a shared package the host doesn't provide; so does the Brain.
  const missing = imports.filter((specifier) => isShared(specifier) && SHIMS[specifier] === undefined);
  if (missing.length > 0) throw new Error(`Not provided by the Brain: ${missing.join(", ")}`);
  const unresolved = imports.filter((specifier) => !isShared(specifier));
  if (unresolved.length > 0) throw new Error(`Unbundled imports: ${unresolved.join(", ")}`);
  return {
    hash: await sha256(pluginJs),
    pluginJs,
    shared: options.shared,
    runtimeImports: imports,
    sourceBytes: Object.values(sourceFiles).reduce((total, file) => total + file.length, 0),
    bundleBytes: pluginJs.length,
    bundleMs: Date.now() - startedAt,
  };
}

/**
 * Bundling in its own Durable Object keeps esbuild-wasm's heap out of the
 * supervisor isolate, which already holds the 22 MB OpenCode module text.
 */
export class PluginBundler extends DurableObject<SupervisorEnv> {
  async bundle(source: string, options?: BundleOptions): Promise<PluginRevision> {
    return bundlePlugin(source, options);
  }

  async bundleCombined(sources: Record<string, string>): Promise<PluginRevision> {
    return bundleCombined(sources);
  }

  async ballast(mb: number, holdMs: number, kind?: "heap" | "buffer") {
    return addBallast(mb, holdMs, kind);
  }

  async releaseBallast() {
    return releaseBallast();
  }

  async memory() {
    return isolateReport();
  }
}

export class BrainSupervisor extends DurableObject<SupervisorEnv> {
  private facetHash?: Promise<string>;
  /** Activation epoch: bumped on every facet (re)start the supervisor causes. */
  private epoch = 0;
  /** Set while a swap is in progress; gated calls wait for it. */
  private swapping?: Promise<unknown>;
  private readonly epochWaiters = new Set<() => void>();
  private bundler: "local" | "do" = "local";

  private get facets(): Facets {
    return (this.ctx as unknown as { facets: Facets }).facets;
  }

  private get exports(): { FakeModel(options?: { props?: unknown }): Fetcher } {
    return (this.ctx as unknown as { exports: { FakeModel(options?: { props?: unknown }): Fetcher } }).exports;
  }

  // --- fake model bookkeeping (called from FakeModel over DO RPC) ---

  async modelRequest(entry: Omit<ModelRequestLog, "seq" | "at">): Promise<{ seq: number; script: ModelScript }> {
    const log = this.ctx.storage.kv.get<ModelRequestLog[]>("model.log") ?? [];
    const seq = log.length + 1;
    log.push({ seq, at: Date.now(), ...entry });
    this.ctx.storage.kv.put("model.log", log);
    return { seq, script: this.ctx.storage.kv.get<ModelScript>("model.script") ?? { chunks: 40, delayMs: 250 } };
  }

  async pluginEvent(event: Omit<PluginEvent, "at">) {
    const log = this.ctx.storage.kv.get<PluginEvent[]>("plugin.events") ?? [];
    log.push({ at: Date.now(), ...event });
    this.ctx.storage.kv.put("plugin.events", log.slice(-500));
  }

  async modelDone(seq: number, outcome: string, chunksSent: number) {
    const log = this.ctx.storage.kv.get<ModelRequestLog[]>("model.log") ?? [];
    const entry = log.find((candidate) => candidate.seq === seq);
    if (entry && entry.outcome === undefined) Object.assign(entry, { outcome, endedAt: Date.now(), chunksSent });
    this.ctx.storage.kv.put("model.log", log);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = url.pathname.replace(/^\/spike\/facet/, "");
    try {
      if (request.method === "GET" && route === "/probe") return Response.json(await this.timed(async () => (await this.gatedBrain()).probe()));
      if (request.method === "GET" && route === "/activation") return Response.json(await this.timed(async () => (await this.gatedBrain()).activation()));
      if (request.method === "POST" && route === "/plugin") {
        const body = (await request.json()) as { source?: unknown; mode?: unknown; bundler?: unknown; shared?: unknown; graceful?: unknown; effectVersion?: unknown };
        if (typeof body.source !== "string") return Response.json({ error: "source must be a string" }, { status: 400 });
        this.bundler = body.bundler === "do" ? "do" : "local";
        return Response.json({
          ...(await this.activate(body.source, body.mode === "bluegreen" ? "bluegreen" : "cold", { shared: body.shared !== false, ...(typeof body.effectVersion === "string" ? { effectVersion: body.effectVersion } : {}) }, body.graceful === true)),
          supervisorIsolate: isolateId(),
        });
      }
      if (request.method === "POST" && route === "/shutdown-abort") {
        // Same code, graceful: close OpenCode (plugin finalizers run), then abort.
        const startedAt = Date.now();
        let resolveSwap!: () => void;
        this.swapping = new Promise<void>((resolve) => (resolveSwap = resolve));
        try {
          const shutdown = await this.brain().shutdown().catch((error: unknown) => ({ error: asError(error) }));
          const shutdownWallMs = Date.now() - startedAt;
          this.restart("spike: graceful restart");
          const abortedAt = Date.now();
          const activation = await this.brain().activation();
          const constructedAt = activation.constructedAt as number | undefined;
          return Response.json({
            downtimeMs: Date.now() - startedAt,
            shutdownWallMs,
            // Wall time from abort to the new facet's constructor, and from there to a settled inventory.
            abortToConstructMs: constructedAt === undefined ? null : constructedAt - abortedAt,
            constructToActiveMs: constructedAt === undefined ? null : Date.now() - constructedAt,
            shutdown,
            state: activation.agentPlugin?.state,
          });
        } finally {
          this.swapping = undefined;
          resolveSwap();
        }
      }
      if (request.method === "GET" && route === "/plugin-events") return Response.json(this.ctx.storage.kv.get("plugin.events") ?? []);
      if (request.method === "GET" && route === "/memory") return Response.json(await this.memory((url.searchParams.get("targets") ?? "supervisor,bundler,facet").split(",")));
      if (request.method === "POST" && route === "/ballast") {
        const target = url.searchParams.get("target") ?? "facet";
        const mb = Number(url.searchParams.get("mb") ?? 4);
        const holdMs = Number(url.searchParams.get("holdMs") ?? 200);
        const kind = url.searchParams.get("kind") === "buffer" ? "buffer" : "heap";
        const startedAt = Date.now();
        try {
          const result =
            target === "supervisor" ? await addBallast(mb, holdMs, kind) : target === "bundler" ? await this.bundlerStub().ballast(mb, holdMs, kind) : await this.brain().ballast(mb, holdMs, kind);
          return Response.json({ target, ok: true, ms: Date.now() - startedAt, ...result, supervisorIsolate: isolateId() });
        } catch (error) {
          return Response.json({ target, ok: false, ms: Date.now() - startedAt, error: asError(error), supervisorIsolate: isolateId() }, { status: 500 });
        }
      }
      if (request.method === "POST" && route === "/ballast/release") {
        const target = url.searchParams.get("target") ?? "facet";
        const result = target === "supervisor" ? releaseBallast() : target === "bundler" ? await this.bundlerStub().releaseBallast() : await this.brain().releaseBallast();
        return Response.json({ target, ...result, supervisorIsolate: isolateId() });
      }
      if (request.method === "POST" && route === "/load") {
        // Many Sessions with one short turn each, created inside the facet.
        const body = (await request.json()) as { sessions?: unknown; directories?: unknown; waitMs?: unknown };
        const directories = Array.isArray(body.directories) ? body.directories.map(String) : [];
        return Response.json(await this.timed(async () => (await this.gatedBrain()).bulkTurns(Number(body.sessions ?? 10), directories, Number(body.waitMs ?? 60_000))));
      }
      if (request.method === "POST" && route === "/plugin-events/reset") {
        this.ctx.storage.kv.put("plugin.events", []);
        return Response.json([]);
      }
      if (request.method === "POST" && route === "/interrupt") {
        const id = url.searchParams.get("id");
        if (!id) return Response.json({ error: "id required" }, { status: 400 });
        return Response.json(await this.timed(async () => (await this.gatedBrain()).interruptTurn(id)));
      }
      if (request.method === "POST" && route === "/abort") {
        // Same code, fresh facet: the closest controllable stand-in for eviction.
        this.restart("spike: simulated eviction");
        return Response.json(await this.timed(async () => this.brain().activation()));
      }
      if (request.method === "POST" && route === "/reload") {
        // New Loader ID for the same code: a revision swap without bundling.
        this.ctx.storage.kv.put("loader.nonce", `:reload:${crypto.randomUUID().slice(0, 8)}`);
        const cutoverAt = Date.now();
        this.restart("spike: reload under a new Loader ID");
        const result = await this.brain().activation().catch((error: unknown) => ({ error: asError(error) }));
        return Response.json({ downtimeMs: Date.now() - cutoverAt, state: (result as Activation).agentPlugin?.state, error: (result as { error?: string }).error });
      }
      if (request.method === "POST" && route === "/warm") return Response.json(await this.warmFresh(url.searchParams.get("tiny") === "1"));
      if (request.method === "POST" && route === "/state") {
        const body = (await request.json()) as { label?: unknown };
        return Response.json(await (await this.gatedBrain()).writeState(String(body.label ?? "unlabelled")));
      }
      if (request.method === "GET" && route === "/state") return Response.json(await (await this.gatedBrain()).readState());
      if (request.method === "GET" && route === "/revision") {
        const current = this.ctx.storage.kv.get<PluginRevision>("revision.current");
        const previous = this.ctx.storage.kv.get<PluginRevision>("revision.previous");
        return Response.json({ epoch: this.epoch, current: current && this.publicRevision(current), previous: previous && this.publicRevision(previous) });
      }
      if (request.method === "POST" && route === "/model/script") {
        const body = (await request.json()) as Partial<ModelScript>;
        const script: ModelScript = {
          chunks: Number(body.chunks ?? 40),
          delayMs: Number(body.delayMs ?? 250),
          ...(typeof body.tool === "string" ? { tool: body.tool, toolArgs: typeof body.toolArgs === "string" ? body.toolArgs : "{}" } : {}),
        };
        this.ctx.storage.kv.put("model.script", script);
        this.ctx.storage.kv.put("model.log", []);
        return Response.json(script);
      }
      if (request.method === "GET" && route === "/model/log") return Response.json(this.ctx.storage.kv.get("model.log") ?? []);
      if (request.method === "POST" && route === "/turn") {
        const body = (await request.json()) as { text?: unknown; directory?: unknown; metadata?: Record<string, string> };
        return Response.json(
          await this.timed(async () =>
            (await this.gatedBrain()).startTurn(String(body.text ?? "hello"), typeof body.directory === "string" ? body.directory : undefined, body.metadata),
          ),
        );
      }
      if (request.method === "POST" && route === "/prompt") {
        const id = url.searchParams.get("id");
        if (!id) return Response.json({ error: "id required" }, { status: 400 });
        const body = (await request.json()) as { text?: unknown };
        return Response.json(await this.timed(async () => (await this.gatedBrain()).promptAgain(id, String(body.text ?? "again"))));
      }
      if (request.method === "POST" && route === "/projects") {
        const body = (await request.json()) as ProjectsBody & { bundler?: unknown };
        this.bundler = body.bundler === "local" ? "local" : "do";
        return Response.json(await this.activateProjects(body));
      }
      if (request.method === "GET" && route === "/projects") {
        const set = this.projectSet();
        return Response.json({
          set: set && { layout: set.layout, hash: set.hash, directories: Object.keys(set.sources).sort(), modules: set.modules, combined: set.combined },
          facet: await (await this.gatedBrain()).projects(),
        });
      }
      if (request.method === "GET" && route === "/plugins") {
        return Response.json(await (await this.gatedBrain()).pluginList(url.searchParams.get("directory") ?? undefined));
      }
      if (request.method === "GET" && route === "/turn") {
        const id = url.searchParams.get("id");
        if (!id) return Response.json({ error: "id required" }, { status: 400 });
        return Response.json(await (await this.gatedBrain()).turnStatus(id));
      }
      if (request.method === "GET" && route === "/events") {
        // Direct pass-through: the client's stream *is* the facet's stream.
        return await this.brain().fetch(new Request("https://facet.internal/events", { signal: request.signal }));
      }
      if (request.method === "GET" && route === "/events/held") return this.heldEvents(request);
      if (request.method === "POST" && route === "/inflight") {
        return Response.json(await this.inflight(Number(url.searchParams.get("ms") ?? 3000), Number(url.searchParams.get("abortAfter") ?? 500), url.searchParams.get("gate") === "1"));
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

  private loaderId(revision: PluginRevision, facetHash: string, nonce = "", projects = this.projectSet()) {
    return `spike-user:brain:${facetHash.slice(0, 16)}:${revision.hash.slice(0, 16)}:${projects?.hash.slice(0, 16) ?? "none"}${nonce}`;
  }

  private projectSet(): ProjectSet | undefined {
    return this.ctx.storage.kv.get<ProjectSet>("projects.set");
  }

  /**
   * Project plugin modules for the Loader set, plus `project-plugins.js`: a
   * manifest from Project directory to a lazy import of that Project's plugin.
   */
  private projectModules(set: ProjectSet | undefined): { modules: Modules; runtimeImports: string[]; bytes: number } {
    const lazy = (directory: string, specifier: string, pick?: boolean) =>
      `  ${JSON.stringify(directory)}: () => import(${JSON.stringify(specifier)})${pick ? `.then((m) => ({ default: m.default[${JSON.stringify(directory)}] }))` : ""},`;
    const modules: Modules = {};
    const runtimeImports = new Set<string>();
    const directories = Object.keys(set?.sources ?? {}).sort();
    if (set?.layout === "modules" && set.modules) {
      modules["project-plugins.js"] = `export default {\n${directories.map((directory) => lazy(directory, `./projects/${slugOf(directory)}.js`)).join("\n")}\n};\n`;
      for (const directory of directories) {
        const revision = set.modules[directory]!;
        modules[`projects/${slugOf(directory)}.js`] = this.ctx.storage.kv.get<string>(`project.js:${revision.hash}`)!;
        for (const specifier of revision.runtimeImports ?? []) runtimeImports.add(specifier);
      }
    } else if (set?.layout === "combined" && set.combined) {
      modules["project-plugins.js"] = `export default {\n${directories.map((directory) => lazy(directory, "./projects.js", true)).join("\n")}\n};\n`;
      modules["projects.js"] = this.ctx.storage.kv.get<string>(`project.js:${set.combined.hash}`)!;
      for (const specifier of set.combined.runtimeImports ?? []) runtimeImports.add(specifier);
    } else {
      modules["project-plugins.js"] = "export default {};\n";
    }
    const bytes = Object.entries(modules).reduce((total, [name, module]) => total + (name === "project-plugins.js" ? 0 : moduleText(module).length), 0);
    return { modules, runtimeImports: [...runtimeImports], bytes };
  }

  private worker(id: string, revision: PluginRevision, projects = this.projectSet()): WorkerStub {
    const project = this.projectModules(projects);
    // One shim per shared specifier the plugins import, named by that specifier.
    const shims = Object.fromEntries(
      [...new Set([...(revision.runtimeImports ?? []), ...project.runtimeImports])].filter(isShared).map((specifier) => [specifier, { js: SHIMS[specifier]! }]),
    );
    const code = (brainJs: string): WorkerCode => ({
      mainModule: "brain.js",
      modules: { "brain.js": brainJs, "plugin.js": revision.pluginJs, ...project.modules, ...shims },
      compatibilityDate: COMPATIBILITY_DATE,
      // OpenCode's workerd bundle imports Node built-ins (`path`, `fs`, ...).
      compatibilityFlags: ["nodejs_compat"],
      // All facet egress goes to the fake model; nothing reaches the Internet.
      globalOutbound: this.exports.FakeModel({ props: {} }),
    });
    // Embedded text: answer synchronously, as before. Asset: fetch on a Loader miss only.
    return this.env.LOADER.get(id, FACET_TEXT !== null ? () => code(FACET_TEXT!) : async () => code(await this.facetText()));
  }

  private brain(): FacetBrain {
    return this.facets.get(FACET, async () => {
      const revision = await this.currentRevision();
      const facetHash = await this.getFacetHash();
      const nonce = this.ctx.storage.kv.get<string>("loader.nonce") ?? "";
      return { class: this.worker(this.loaderId(revision, facetHash, nonce), revision).getDurableObjectClass("Brain") };
    });
  }

  /** Calls made through here wait out an in-progress swap instead of hitting a dying facet. */
  private async gatedBrain(): Promise<FacetBrain> {
    while (this.swapping) await this.swapping.catch(() => undefined);
    return this.brain();
  }

  private restart(reason: string) {
    this.facets.abort(FACET, new Error(reason));
    this.epoch++;
    for (const wake of this.epochWaiters) wake();
    this.epochWaiters.clear();
  }

  private nextEpoch(after: number): Promise<void> {
    if (this.epoch !== after) return Promise.resolve();
    return new Promise((resolve) => this.epochWaiters.add(resolve));
  }

  /** Hashed at build time: hashing 22 MB at runtime is itself a 22-45 MB allocation. */
  private getFacetHash(): Promise<string> {
    this.facetHash ??= Promise.resolve(FACET_META.hash);
    return this.facetHash;
  }

  /**
   * The facet's module text. Embedded, it sits in this isolate for its whole
   * life. As an asset, it is fetched only when Worker Loader has no cached
   * isolate for the ID and calls back for code, and is garbage afterwards.
   */
  private async facetText(): Promise<string> {
    if (FACET_TEXT !== null) return FACET_TEXT;
    if (!this.env.ASSETS) throw new Error("FACET_SOURCE=asset needs the ASSETS binding");
    const startedAt = Date.now();
    const response = await this.env.ASSETS.fetch("https://assets.internal/brain-facet.js");
    if (!response.ok) throw new Error(`facet asset: HTTP ${response.status}`);
    const text = await response.text();
    facetFetches().push({ at: startedAt, ms: Date.now() - startedAt });
    return text;
  }

  private async currentRevision(): Promise<PluginRevision> {
    const existing = this.ctx.storage.kv.get<PluginRevision>("revision.current");
    if (existing) return existing;
    const revision = await this.bundle(INITIAL_FACET_PLUGIN);
    this.ctx.storage.kv.put("revision.current", revision);
    return revision;
  }

  private async bundle(source: string, options: BundleOptions = { shared: true }, shard?: string): Promise<PluginRevision> {
    if (this.bundler === "do" && this.env.PLUGIN_BUNDLER) {
      const startedAt = Date.now();
      const revision = (await this.bundlerStub(shard).bundle(source, options)) as PluginRevision;
      return { ...revision, bundleMs: Date.now() - startedAt };
    }
    return bundlePlugin(source, options);
  }

  /** A shard name fans bundling out over several bundler DOs. */
  private bundlerStub(shard?: string) {
    if (!this.env.PLUGIN_BUNDLER) throw new Error("no PLUGIN_BUNDLER binding");
    return this.env.PLUGIN_BUNDLER.get(this.env.PLUGIN_BUNDLER.idFromName(`bundler:${this.ctx.id.toString()}${shard ? `:${shard}` : ""}`));
  }

  private async memory(targets: string[]) {
    const settle = async (call: () => Promise<Record<string, unknown>>) => {
      const startedAt = Date.now();
      try {
        return { ...(await call()), ms: Date.now() - startedAt };
      } catch (error) {
        return { error: asError(error), ms: Date.now() - startedAt };
      }
    };
    const fetches = facetFetches();
    return {
      supervisor: { ...isolateReport(), epoch: this.epoch, facetMeta: FACET_META, facetFetchCount: fetches.length, facetFetches: fetches.slice(-5) },
      ...(targets.includes("bundler") ? { bundler: await settle(async () => ({ ...(await this.bundlerStub().memory()) })) } : {}),
      ...(targets.includes("facet") ? { facet: await settle(() => this.brain().memory()) } : {}),
    };
  }

  private publicRevision(revision: PluginRevision) {
    const { pluginJs: _pluginJs, ...rest } = revision;
    return rest;
  }

  /**
   * Isolate-creation and compile cost without a swap: load the current code
   * (or a tiny module) under a never-seen ID and call its Warmup entrypoint.
   */
  private async warmFresh(tiny: boolean) {
    const nonce = `:warm:${crypto.randomUUID().slice(0, 8)}`;
    const startedAt = Date.now();
    if (tiny) {
      const worker = this.env.LOADER.get(`spike-user:tiny${nonce}`, () => ({
        mainModule: "tiny.js",
        modules: { "tiny.js": `import { WorkerEntrypoint } from "cloudflare:workers"; export class Warmup extends WorkerEntrypoint { ping() { return { tiny: true }; } }` },
        compatibilityDate: COMPATIBILITY_DATE,
        globalOutbound: null,
      }));
      const result = await worker.getEntrypoint("Warmup").ping();
      return { tiny: true, warmMs: Date.now() - startedAt, result };
    }
    const revision = await this.currentRevision();
    const worker = this.worker(this.loaderId(revision, await this.getFacetHash(), nonce), revision);
    const first = await worker.getEntrypoint("Warmup").ping();
    const warmMs = Date.now() - startedAt;
    const againAt = Date.now();
    const second = await worker.getEntrypoint("Warmup").ping();
    return { tiny: false, warmMs, secondPingMs: Date.now() - againAt, first, second };
  }

  /**
   * Bundle, (optionally warm), swap, and health-check on OpenCode's own plugin
   * inventory. The facet's SQLite is never touched; only the code changes. A
   * candidate that fails to boot or whose plugin is not `active` is rolled back.
   */
  private async activate(source: string, mode: "cold" | "bluegreen", options: BundleOptions = { shared: true }, graceful = false) {
    const previous = await this.currentRevision();
    let candidate: PluginRevision;
    try {
      candidate = await this.bundle(source, options);
    } catch (error) {
      return { activated: false, stage: "bundle", error: asError(error), kept: this.publicRevision(previous) };
    }

    let resolveSwap!: () => void;
    this.swapping = new Promise<void>((resolve) => (resolveSwap = resolve));
    try {
      const facetHash = await this.getFacetHash();
      let warm: { warmMs: number; result: unknown } | undefined;
      if (mode === "bluegreen") {
        // Old facet keeps serving while the candidate isolate compiles.
        const startedAt = Date.now();
        const result = await this.worker(this.loaderId(candidate, facetHash), candidate).getEntrypoint("Warmup").ping();
        warm = { warmMs: Date.now() - startedAt, result };
      }
      const cutoverAt = Date.now();
      // Graceful: close the old revision's OpenCode first so its plugin finalizers run.
      const shutdown = graceful ? await this.brain().shutdown().catch((error: unknown) => ({ error: asError(error) })) : undefined;
      const shutdownWallMs = Date.now() - cutoverAt;
      this.ctx.storage.kv.put("revision.current", candidate);
      this.ctx.storage.kv.delete("loader.nonce");
      this.restart("spike: plugin revision changed");
      const abortedAt = Date.now();
      const swap = await this.timed(() => this.brain().activation()).catch((error: unknown) => ({
        elapsedMs: -1,
        result: { booted: false, error: asError(error) } as Activation,
      }));
      const downtimeMs = Date.now() - cutoverAt;
      const constructedAt = (swap.result as { constructedAt?: number }).constructedAt;
      const phases = { shutdownWallMs, abortToConstructMs: constructedAt === undefined ? null : constructedAt - abortedAt, constructToActiveMs: constructedAt === undefined ? null : Date.now() - constructedAt };

      if (swap.result.booted && swap.result.agentPlugin?.state.status === "active") {
        this.ctx.storage.kv.put("revision.previous", previous);
        return { activated: true, mode, graceful, shutdown, phases, bundleMs: candidate.bundleMs, warm, downtimeMs, revision: this.publicRevision(candidate), swap };
      }

      this.ctx.storage.kv.put("revision.current", previous);
      const rollbackAt = Date.now();
      this.restart("spike: rolling back failed plugin revision");
      const restored = await this.timed(() => this.brain().activation());
      return { activated: false, stage: "activation", mode, graceful, shutdown, warm, failed: swap, rollbackMs: Date.now() - rollbackAt, restored, kept: this.publicRevision(previous) };
    } finally {
      this.swapping = undefined;
      resolveSwap();
    }
  }

  /**
   * Replace some or all Project plugins, bundle what changed, and swap the
   * facet. The swap is graceful (OpenCode closed before the abort). Project
   * instances are built lazily on a Session's first call, so the activation
   * check here only covers the default Location; Project plugins are checked
   * by prompting a Session in that Project.
   */
  private async activateProjects(body: ProjectsBody) {
    const previous = this.projectSet();
    const layout: ProjectLayout = body.layout ?? previous?.layout ?? "modules";
    const sources: Record<string, ProjectSource> = body.replace ? {} : { ...(previous?.sources ?? {}) };
    for (const directory of body.template?.dirs ?? []) {
      const source = projectSource(directory, body.template!.rev, body.template!);
      sources[directory] = { source, sourceHash: await sha256(source) };
    }
    for (const [directory, source] of Object.entries(body.set ?? {})) {
      if (source === null) delete sources[directory];
      else sources[directory] = { source, sourceHash: await sha256(source) };
    }
    const directories = Object.keys(sources).sort();
    const next: ProjectSet = { layout, sources, hash: "" };
    const bundleStartedAt = Date.now();
    const bundleTimes: number[] = [];
    try {
      if (layout === "modules") {
        next.modules = {};
        const changed = directories.filter((directory) => {
          const prior = previous?.layout === "modules" ? previous.modules?.[directory] : undefined;
          // Only a Project whose source changed is rebuilt.
          if (prior && previous?.sources[directory]?.sourceHash === sources[directory]!.sourceHash) {
            next.modules![directory] = prior;
            return false;
          }
          return true;
        });
        const bundleOne = async (directory: string) => {
          const revision = await this.bundle(sources[directory]!.source, { shared: true }, body.parallel ? directory : undefined);
          bundleTimes.push(revision.bundleMs);
          this.ctx.storage.kv.put(`project.js:${revision.hash}`, revision.pluginJs);
          next.modules![directory] = this.publicRevision(revision) as PluginRevision;
        };
        if (body.parallel) await Promise.all(changed.map(bundleOne));
        else for (const directory of changed) await bundleOne(directory);
        next.hash = await sha256(JSON.stringify(["modules", directories.map((directory) => [directory, next.modules![directory]!.hash])]));
      } else if (directories.length > 0) {
        const unchanged =
          previous?.layout === "combined" &&
          previous.combined &&
          JSON.stringify(Object.keys(previous.sources).sort().map((d) => [d, previous.sources[d]!.sourceHash])) ===
            JSON.stringify(directories.map((d) => [d, sources[d]!.sourceHash]));
        if (unchanged) next.combined = previous.combined;
        else {
          const revision = await this.bundleProjectsCombined(Object.fromEntries(directories.map((directory) => [directory, sources[directory]!.source])));
          bundleTimes.push(revision.bundleMs);
          this.ctx.storage.kv.put(`project.js:${revision.hash}`, revision.pluginJs);
          next.combined = this.publicRevision(revision) as PluginRevision;
        }
        next.hash = await sha256(JSON.stringify(["combined", next.combined!.hash]));
      } else {
        next.hash = await sha256("none");
      }
    } catch (error) {
      return { activated: false, stage: "bundle", error: asError(error) };
    }
    const bundleMs = Date.now() - bundleStartedAt;
    const projectModules = this.projectModules(next);
    const revision = await this.currentRevision();
    const moduleSetBytes =
      FACET_META.bytes + revision.pluginJs.length + projectModules.bytes +
      [...new Set([...(revision.runtimeImports ?? []), ...projectModules.runtimeImports])].filter(isShared).reduce((total, specifier) => total + SHIMS[specifier]!.length, 0);

    let resolveSwap!: () => void;
    this.swapping = new Promise<void>((resolve) => (resolveSwap = resolve));
    try {
      const cutoverAt = Date.now();
      const shutdown = body.graceful !== false ? await this.brain().shutdown().catch((error: unknown) => ({ error: asError(error) })) : undefined;
      const shutdownWallMs = Date.now() - cutoverAt;
      this.ctx.storage.kv.put("projects.set", next);
      this.ctx.storage.kv.delete("loader.nonce");
      this.restart("spike: Project plugins changed");
      const abortedAt = Date.now();
      const swap = await this.timed(() => this.brain().activation()).catch((error: unknown) => ({
        elapsedMs: -1,
        result: { booted: false, error: asError(error) } as Activation,
      }));
      const downtimeMs = Date.now() - cutoverAt;
      const constructedAt = (swap.result as { constructedAt?: number }).constructedAt;
      const summary = {
        layout,
        projects: directories.length,
        bundled: bundleTimes.length,
        bundleMs,
        bundleTimes,
        projectBytes: projectModules.bytes,
        moduleSetBytes,
        downtimeMs,
        phases: { shutdownWallMs, abortToConstructMs: constructedAt === undefined ? null : constructedAt - abortedAt, constructToActiveMs: constructedAt === undefined ? null : Date.now() - constructedAt },
        loaderId: this.loaderId(revision, await this.getFacetHash(), "", next),
      };
      if (swap.result.booted && swap.result.agentPlugin?.state.status === "active") return { activated: true, ...summary };
      if (previous) this.ctx.storage.kv.put("projects.set", previous);
      else this.ctx.storage.kv.delete("projects.set");
      this.restart("spike: rolling back Project plugins");
      await this.brain().activation();
      return { activated: false, stage: "activation", failed: swap.result, ...summary };
    } finally {
      this.swapping = undefined;
      resolveSwap();
    }
  }

  private async bundleProjectsCombined(sources: Record<string, string>): Promise<PluginRevision> {
    if (this.bundler === "do" && this.env.PLUGIN_BUNDLER) {
      const startedAt = Date.now();
      const stub = this.env.PLUGIN_BUNDLER.get(this.env.PLUGIN_BUNDLER.idFromName(`bundler:${this.ctx.id.toString()}`));
      const revision = (await stub.bundleCombined(sources)) as PluginRevision;
      return { ...revision, bundleMs: Date.now() - startedAt };
    }
    return bundleCombined(sources);
  }

  /**
   * The supervisor owns the client-facing SSE stream. It re-subscribes to the
   * facet after every restart and tells the client which epoch it is on, so a
   * swap is a marked gap rather than a dropped connection.
   */
  private heldEvents(request: Request): Response {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    const send = (event: string, data: unknown) => writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const pump = async () => {
      let clientGone = false;
      request.signal.addEventListener("abort", () => (clientGone = true));
      while (!clientGone) {
        const epoch = this.epoch;
        const startedAt = Date.now();
        try {
          while (this.swapping) await this.swapping.catch(() => undefined);
          const upstream = await this.brain().fetch(new Request("https://facet.internal/events"));
          await send("supervisor", { type: "subscribed", epoch, subscribeMs: Date.now() - startedAt });
          const reader = upstream.body!.getReader();
          // Stop reading this facet's stream as soon as the supervisor restarts it.
          const swapped = this.nextEpoch(epoch).then(() => "swapped" as const);
          for (;;) {
            const next = await Promise.race([reader.read(), swapped]);
            if (next === "swapped") {
              await reader.cancel().catch(() => undefined);
              await send("supervisor", { type: "epoch-ended", epoch, reason: "swap" });
              break;
            }
            if (next.done) {
              await send("supervisor", { type: "epoch-ended", epoch, reason: "upstream-ended" });
              break;
            }
            await writer.write(next.value);
          }
        } catch (error) {
          if (clientGone) break;
          await send("supervisor", { type: "epoch-ended", epoch, reason: asError(error) }).catch(() => (clientGone = true));
          await sleep(200);
        }
      }
      await writer.close().catch(() => undefined);
    };
    this.ctx.waitUntil(pump().catch(() => undefined));
    return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }

  /**
   * What an RPC in flight sees when the facet restarts, and whether a call
   * issued during the swap succeeds with the activation gate on or off.
   */
  private async inflight(ms: number, abortAfter: number, gate: boolean) {
    const startedAt = Date.now();
    const settle = (promise: Promise<unknown>) =>
      promise.then(
        (value) => ({ ok: true, atMs: Date.now() - startedAt, value }),
        (error: unknown) => ({ ok: false, atMs: Date.now() - startedAt, error: asError(error) }),
      );
    await this.brain().activation();
    const inFlight = settle(this.brain().slow(ms));
    await sleep(abortAfter);
    let resolveSwap!: () => void;
    if (gate) this.swapping = new Promise<void>((resolve) => (resolveSwap = resolve));
    const stale = this.brain();
    this.restart("spike: abort during in-flight RPC");
    // A stub obtained before the restart, and a call made while restarting.
    const staleStub = settle(stale.slow(10));
    const duringSwap = settle(gate ? this.gatedBrain().then((brain) => brain.slow(10)) : this.brain().slow(10));
    if (gate) {
      await this.brain().activation();
      this.swapping = undefined;
      resolveSwap();
    }
    return { abortAfter, gate, inFlight: await inFlight, staleStub: await staleStub, duringSwap: await duringSwap };
  }
}
