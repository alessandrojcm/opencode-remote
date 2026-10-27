import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PoolWorker, WorkerRequest } from "vite-plus/test/node";
import { describe, expect, it, vi } from "vite-plus/test";
import { boundedWarmWorker, boundWarmModules } from "./pool-warm.ts";

describe("Worker warm module budget", () => {
  it("counts cache contents for every alias and leaves omitted modules for lazy fetch", () => {
    const dir = mkdtempSync(join(tmpdir(), "warm-pool-"));

    try {
      const tmp = join(dir, "module.js");
      writeFileSync(tmp, "x".repeat(18 * 1024 * 1024));
      const entry = { cached: true, tmp };
      const warm = { first: entry, alias: entry, small: { code: "export default 1" } };
      const bounded = boundWarmModules(warm, 120 * 1024 * 1024);
      expect(Object.keys(bounded)).toEqual(["first", "small"]);
      expect(bounded).not.toHaveProperty("alias");
      expect(warm.alias).toBe(entry);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
  it("preserves small entries and drops unreadable cache entries", () => {
    const small = { a: { code: "ok" }, b: { externalize: "node:fs" } };
    expect(boundWarmModules(small)).toEqual(small);
    expect(boundWarmModules({ missing: { cached: true, tmp: "/no/such/cache" } })).toEqual({});
  });
});

describe("pool RPC adapter", () => {
  it("bounds only the matching warm reply, preserves lazy fetch and clears listeners on stop", async () => {
    const callbacks = new Set<Parameters<PoolWorker["on"]>[1]>();
    const sent: WorkerRequest[] = [];

    const underlying: PoolWorker = {
      name: "fake",
      on: (_event, callback) => {
        callbacks.add(callback);
      },
      off: (_event, callback) => {
        callbacks.delete(callback);
      },
      send: (message) => {
        sent.push(message);
      },
      deserialize: (data) => data,
      start: async () => {},
      stop: async () => {},
    };

    const worker = boundedWarmWorker(underlying);
    const base: WorkerRequest = { __vitest_worker_request__: true, type: "stop" };

    const emit = (message: { t: string; m: string; i: string }) => {
      for (const callback of callbacks) callback(message);
    };

    const listener = vi.fn();
    worker.on("message", listener);
    const big = { huge: { code: "x".repeat(5 * 1024 * 1024) } };
    const fetchReply = Object.assign({}, base, { t: "s", i: "fetch", r: big });
    emit({ t: "q", m: "fetch", i: "fetch" });
    worker.send(fetchReply);
    expect(sent.at(-1)).toBe(fetchReply);
    emit({ t: "q", m: "fetchWarmModules", i: "warm" });
    const unrelated = Object.assign({}, base, { t: "s", i: "other", r: big });
    worker.send(unrelated);
    expect(sent.at(-1)).toBe(unrelated);
    const warm = Object.assign({}, base, { t: "s", i: "warm", r: big });
    worker.send(warm);
    expect(sent.at(-1)).toEqual({ ...warm, r: {} });
    // The same omitted module is passed through on the subsequent fetch reply.
    emit({ t: "q", m: "fetch", i: "lazy" });
    const lazy = Object.assign({}, base, { t: "s", i: "lazy", r: big.huge });
    worker.send(lazy);
    expect(sent.at(-1)).toBe(lazy);
    emit({ t: "q", m: "fetchWarmModules", i: "error" });
    const error = Object.assign({}, base, { t: "s", i: "error", e: "failure" });
    worker.send(error);
    expect(sent.at(-1)).toBe(error);
    worker.off("message", listener);
    expect(callbacks.size).toBe(0);
    worker.on("message", listener);
    emit({ t: "q", m: "fetchWarmModules", i: "stale" });
    await worker.stop();
    expect(callbacks.size).toBe(0);
    const stale = Object.assign({}, base, { t: "s", i: "stale", r: big });
    worker.send(stale);
    expect(sent.at(-1)).toBe(stale);
  });
  it("budgets unicode and JSON escapes conservatively", () => {
    const value = { escaped: { code: '雪"\\\n'.repeat(100) } };
    const estimate = 1024 + 6 * ("escaped".length + JSON.stringify(value.escaped).length + 16);
    expect(boundWarmModules(value, estimate - 1)).toEqual({});
    expect(boundWarmModules(value, estimate)).toEqual(value);
  });
});
