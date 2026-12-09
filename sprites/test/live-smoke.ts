import { NodeSocket } from "@effect/platform-node";
import { Effect, Layer, Redacted, Result } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { buildSpritesFixture } from "../../tooling/test/sprites-fixture.ts";
import {
  ExecSocket,
  Sprites,
  SpritesError,
  type ServiceGrant,
  type SpritesInterface,
} from "../src/index.ts";

const token = process.env.SPRITE_TOKEN;

if (!token) throw new Error("SPRITE_TOKEN is required; activate it through fnox");

const id = crypto.randomUUID().slice(0, 8);
const name = `sbx-ticket65-${id}`;
const fork = `${name}-fork`;

/**
 * Node exec: Node's global (undici) WebSocket, given the Bearer token as a handshake header. Not
 * tooling's `nodeExec`: importing tooling here makes this package's declaration build emit
 * `.d.ts` files into `tooling/`.
 */
const nodeExec = ExecSocket.layerWebSocket.pipe(
  Layer.provide(NodeSocket.layerWebSocketConstructor),
);

const connect = (secret: Redacted.Redacted<string>) =>
  Effect.runPromise(
    Sprites.pipe(
      Effect.provide(
        Sprites.layer({ prefix: "sbx-", token: secret }).pipe(Layer.provide(nodeExec)),
      ),
    ),
  );

const sprites = await connect(Redacted.make(token));

/** Runs one step; a failure names the step and at most the API's error code. */
let step = "setup";

const run = <A>(label: string, effect: Effect.Effect<A, SpritesError>) => {
  step = label;

  return Effect.runPromise(effect);
};

console.log(`LIVE_SMOKE_RESOURCE=${name}`);

const created = new Set<string>();
const grants: ServiceGrant[] = [];
const minted: Redacted.Redacted<string>[] = [];
const directory = await mkdtemp(resolve(tmpdir(), "ticket65-live-bundle-"));
let runtime: Miniflare | undefined;

/** The Sprites 2 operations: lease, labels, service, checkpoint/fork, grants, child token. */
async function sprites2(service: SpritesInterface) {
  const self = await Effect.runPromise(Effect.result(service.tokenSelf()));

  if (Result.isFailure(self) || self.success.format !== "macaroon") {
    console.log("LIVE_SMOKE_SPRITES2=skipped (not a Sprites 2 macaroon token)");

    return;
  }

  const lease = await run("keepAwake", service.keepAwake(name, "1 minute"));
  const read = await run("getKeepAwake", service.getKeepAwake(name));
  const released = await run("releaseKeepAwake", service.releaseKeepAwake(name));

  if (lease.until === null || read.until !== lease.until || released.until !== null)
    throw new Error("Keep-awake mismatch");

  const labels = (await run("get", service.get(name))).labels;

  await run("setLabels", service.setLabels(name, [...labels, `ticket65-${id}`]));

  if (!(await run("get", service.get(name))).labels.includes(`ticket65-${id}`))
    throw new Error("Label mismatch");

  await run(
    "putService",
    service.putService(name, "smoke", {
      endpoint: { port: 2222, protocol: "tcp" },
      process: { argv: ["sleep", "infinity"] },
    }),
  );

  const smoke = await run("getService", service.getService(name, "smoke"));

  if (smoke.exposure !== "internal" || !smoke.internalUrl?.includes(`smoke--${name}`))
    throw new Error("Service mismatch");

  await run("checkpoint", service.checkpoint(name, "smoke", "ticket 65 live smoke"));
  created.add(fork);

  const forked = await run("fork", service.fork(name, "smoke", fork));

  if (forked.name !== fork) throw new Error("Fork mismatch");

  grants.push(
    await run(
      "createGrant(cluster)",
      service.createGrant({
        scope: "cluster",
        cluster: "default",
        id: `t65-${id}`,
        service: "smoke",
        source: fork,
        target: name,
      }),
    ),
  );
  grants.push(
    await run(
      "createGrant(org)",
      service.createGrant({
        scope: "org",
        id: `t65-${id}`,
        service: "smoke",
        sourceLabels: [`ticket65-${id}-source`],
        targetLabels: [`ticket65-${id}`],
      }),
    ),
  );

  const clusterGrants = await run(
    "listGrants(cluster)",
    service.listGrants({ scope: "cluster", cluster: "default" }),
  );

  if (!clusterGrants.some((grant) => grant.id === `t65-${id}` && grant.target === name))
    throw new Error("Cluster grant mismatch");

  const child = await run(
    "mintToken",
    service.mintToken({
      ttl: "10 minutes",
      description: `ticket65 ${id}`,
      namePrefix: `${name}-child-`,
      maxSprites: 1,
      sprites: new Map([["*", ["read"]]]),
    }),
  );

  minted.push(child.token);

  const childSelf = await run("tokenSelf(child)", (await connect(child.token)).tokenSelf());

  if (childSelf.spritesCreated !== 0) throw new Error("Child token mismatch");

  await run("stop(fork)", service.stop(fork));
  await run("revokeToken", service.revokeToken(child.token));
  minted.pop();

  const revoked = await Effect.runPromise(Effect.result((await connect(child.token)).tokenSelf()));

  if (Result.isSuccess(revoked)) throw new Error("Revoked token still works");

  console.log("LIVE_SMOKE_SPRITES2=passed");
}

/** Revokes, deletes and destroys everything this run made, then checks nothing is left. */
async function cleanup() {
  for (const child of minted)
    await Effect.runPromise(Effect.result(sprites.revokeToken(child))).then((result) =>
      console.log(`LIVE_SMOKE_CLEANUP=token:${Result.isSuccess(result) ? "revoked" : "FAILED"}`),
    );

  for (const grant of grants)
    await Effect.runPromise(Effect.result(sprites.deleteGrant(grant))).then((result) =>
      console.log(
        `LIVE_SMOKE_CLEANUP=grant:${grant.scope}/${grant.id}:${Result.isSuccess(result) ? "deleted" : "FAILED"}`,
      ),
    );

  for (const sprite of [...created].reverse())
    await Effect.runPromise(Effect.result(sprites.destroy(sprite))).then((result) =>
      console.log(
        `LIVE_SMOKE_CLEANUP=${sprite}:${Result.isSuccess(result) ? "destroyed" : "FAILED"}`,
      ),
    );

  // Destroyed Sprites can linger in listings for a few seconds.
  let remaining: string[] = [];

  for (let attempt = 0; attempt < 10; attempt++) {
    const left = await Effect.runPromise(Effect.result(sprites.list()));

    const leftGrants = await Effect.runPromise(
      Effect.result(
        Effect.all([
          sprites.listGrants({ scope: "org" }),
          sprites.listGrants({ scope: "cluster", cluster: "default" }),
        ]),
      ),
    );

    remaining = [
      ...(Result.isSuccess(left) ? left.success.map((info) => info.name) : ["<list failed>"]),
      ...(Result.isSuccess(leftGrants)
        ? leftGrants.success.flat().map((grant) => `grant:${grant.id}`)
        : ["<grant list failed>"]),
    ].filter((entry) => entry.includes(id) || entry.startsWith("<"));

    if (remaining.length === 0) break;

    await Effect.runPromise(Effect.sleep("2 seconds"));
  }

  console.log(
    `LIVE_SMOKE_CLEANUP_REMAINING=${remaining.length === 0 ? "none" : remaining.join(",")}`,
  );
}

try {
  created.add(name);
  await run("create", sprites.create(name, ["ticket65-smoke"]));

  const info = await run("get", sprites.get(name));
  const result = await run("exec", sprites.exec(name, ["printf", "ticket65-ok"]));

  const stdin = await run(
    "exec(stdin)",
    sprites.exec(name, ["sh", "-c", "cat; echo err >&2; exit 3"], {
      input: Redacted.make(`stdin-${id}`),
    }),
  );

  if (
    info.name !== name ||
    result.stdout !== "ticket65-ok" ||
    result.exitCode !== 0 ||
    stdin.stdout !== `stdin-${id}` ||
    stdin.stderr !== "err\n" ||
    stdin.exitCode !== 3
  )
    throw new Error("Live transport result mismatch");

  console.log("LIVE_SMOKE_NODE=passed");
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await buildSpritesFixture(directory),
      compatibilityDate: "2026-10-18",
      compatibilityFlags: ["nodejs_compat"],
    }),
  );

  const response = await runtime.dispatchFetch(`http://localhost/exec?name=${name}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const body = await response.text();

  if (response.status !== 200 || body !== JSON.stringify({ name, stdout: "ticket30-worker-ok" }))
    throw new Error("Worker transport result mismatch");

  console.log("LIVE_SMOKE_WORKER=passed");

  await sprites2(sprites);
} catch (error) {
  // Only our own error fields: the step, and a SpritesError's reason and API code.
  const detail =
    error instanceof SpritesError ? `${error.reason}:${error.code ?? "-"}` : "details suppressed";

  console.error(`LIVE_SMOKE=failed at ${step} (${detail})`);
  process.exitCode = 1;
} finally {
  try {
    await runtime?.dispose();
  } finally {
    try {
      await cleanup();
    } finally {
      await rm(directory, { recursive: true });
    }
  }
}
