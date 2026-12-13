// The relay node's lifecycle with the real tailnet engine, offline (TS_CONTROL_URL never answers).
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { expect, test } from "vite-plus/test";

const slow = { timeout: 30_000 };

/** The parts of the engine's global API (`tailnet/go/main.go`) these tests wrap. */
interface EngineNode {
  close: () => Promise<void>;
}

interface NodeConfig {
  readonly hostname: string;
}

declare global {
  var __tailnet: { newNode: (config: NodeConfig) => EngineNode };
}

// The engine is one per isolate; record each Go node it creates and closes, in order.
const recordNodes = () =>
  runInDurableObject(env.NODE.getByName("recorder"), async (instance) => {
    await instance.tailnet();
    const api = globalThis.__tailnet;
    const events: string[] = [];
    const newNode = api.newNode;
    let created = 0;

    api.newNode = (config: NodeConfig) => {
      const id = ++created;
      const node = newNode(config);
      const close = node.close;

      events.push(`create ${id}`);
      node.close = () => {
        events.push(`close ${id}`);

        return close();
      };

      return node;
    };

    return events;
  });

test("the node starts offline and keeps itself alive with an alarm", slow, async () => {
  const stub = env.NODE.getByName("offline");

  expect((await stub.tailnetStatus()).state).not.toBe("Running");
  const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());

  expect(alarm).not.toBeNull();
});

test("overlapping first callers share one node", slow, async () => {
  const events = await recordNodes();
  const stub = env.NODE.getByName("overlap");

  await Promise.all([
    stub.tailnetStatus(),
    stub.tailnetStatus(),
    runInDurableObject(stub, (instance) => instance.tailnet()),
  ]);
  await runDurableObjectAlarm(stub);

  expect(events).toEqual(["create 1"]);
});

test("a reset object stops its old node when it starts a new one", slow, async () => {
  const events = await recordNodes();
  const stub = env.NODE.getByName("reset");

  await stub.tailnetStatus();
  await runInDurableObject(stub, (_instance, state) => state.abort("reset")).catch(() => {});
  await env.NODE.getByName("reset").tailnetStatus();
  await env.NODE.getByName("reset").tailnetStatus();

  expect(events).toEqual(["create 1", "close 1", "create 2"]);
});
