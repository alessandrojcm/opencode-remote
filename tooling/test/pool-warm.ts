import { readFileSync } from "node:fs";
import { Schema } from "effect";
import type { PoolRunnerInitializer, PoolWorker } from "vite-plus/test/node";

const WarmModule = Schema.Struct({
  cached: Schema.optional(Schema.Boolean),
  tmp: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  externalize: Schema.optional(Schema.String),
});

const WarmModulesSchema = Schema.Record(Schema.String, WarmModule);

type WarmModules = typeof WarmModulesSchema.Type;

const isWarmModules = Schema.is(WarmModulesSchema);

const isWarmRequest = Schema.is(
  Schema.Struct({
    t: Schema.Literal("q"),
    m: Schema.Literal("fetchWarmModules"),
    i: Schema.String,
  }),
);

const isResponse = Schema.is(Schema.Struct({ t: Schema.Literal("s"), i: Schema.String }));
const hasWarmResult = Schema.is(Schema.Struct({ r: WarmModulesSchema }));

// The workerd WebSocket limit is 32 MiB. Account conservatively for JSON
// escaping and the structured-serialization envelope, including aliases.
const budget = 24 * 1024 * 1024;

export function boundWarmModules(value: WarmModules, limit = budget): WarmModules {
  const result: Record<string, typeof WarmModule.Type> = Object.create(null);
  let size = 1024;

  for (const [key, module] of Object.entries(value)) {
    let bytes: number;

    try {
      let expanded = module;

      if (module.cached === true && module.tmp !== undefined) {
        expanded = { ...module, code: readFileSync(module.tmp, "utf8") };
      }

      // Six bytes per UTF-16 code unit bounds JSON escapes and UTF-8 encoding.
      bytes = 6 * (key.length + JSON.stringify(expanded).length + 16);
    } catch {
      // Missing cache files are already omitted by the Cloudflare pool.
      continue;
    }

    if (size + bytes <= limit) {
      result[key] = module;
      size += bytes;
    }
  }

  return result;
}

export function boundedWarmPool(pool: PoolRunnerInitializer): PoolRunnerInitializer {
  return {
    ...pool,
    createPoolWorker: (options) => boundedWarmWorker(pool.createPoolWorker(options)),
  };
}

export function boundedWarmWorker(worker: PoolWorker): PoolWorker {
  const pending = new Set<string>();
  const listeners = new Map<Parameters<PoolWorker["on"]>[1], Parameters<PoolWorker["on"]>[1]>();

  return {
    name: worker.name,
    reportMemory: worker.reportMemory,
    cacheFs: worker.cacheFs,
    start: () => worker.start(),
    stop: async () => {
      pending.clear();

      for (const wrapped of listeners.values()) worker.off("message", wrapped);
      listeners.clear();
      await worker.stop();
    },
    deserialize: (data) => worker.deserialize(data),
    canReuse: worker.canReuse ? (task) => worker.canReuse!(task) : undefined,
    on(event, callback) {
      if (event !== "message") return worker.on(event, callback);

      const existing = listeners.get(callback);

      if (existing) return worker.on(event, existing);

      const wrapped: typeof callback = (...args) => {
        if (isWarmRequest(args[0])) pending.add(args[0].i);
        callback(...args);
      };

      listeners.set(callback, wrapped);
      worker.on(event, wrapped);
    },
    off(event, callback) {
      if (event !== "message") return worker.off(event, callback);

      worker.off(event, listeners.get(callback) ?? callback);
      listeners.delete(callback);
    },
    send(message) {
      if (
        isResponse(message) &&
        pending.delete(message.i) &&
        hasWarmResult(message) &&
        isWarmModules(message.r)
      ) {
        const bounded = Object.assign({}, message, { r: boundWarmModules(message.r) });
        worker.send(bounded);
      } else worker.send(message);
    },
  };
}
