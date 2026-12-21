import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { BRAIN_HOST_VERSION } from "../src/brain-plugins/host.ts";
import {
  plugins,
  probeSource,
  sleep,
  startTurnBrain,
  type TurnBrain,
  waitFor,
} from "./brain-host-fixture.ts";

/** Version-checked hot reload of Brain plugins, including brain.task mid-turn. */

let brain: TurnBrain;

beforeAll(async () => {
  brain = await startTurnBrain();
}, 60000);

afterAll(async () => {
  await brain?.stop();
});

test("reloads keep the previous version on import or setup failure", async () => {
  const { h, directory, probe, reload } = brain;

  expect(await probe()).toBe("v1");

  writeFileSync(path.join(directory, "probe.mjs"), probeSource("v2"));
  expect(await reload("v2")).toBe(true);

  // A file that does not import, or was built for another server, is never registered.
  writeFileSync(path.join(directory, "probe.mjs"), "export const = broken;");
  h.signal("SIGHUP");
  await waitFor(() => /Brain plugin refused/.test(h.output()));
  expect(await probe()).toBe("v2");

  writeFileSync(
    path.join(directory, "probe.mjs"),
    probeSource("v3").replace(BRAIN_HOST_VERSION, "0+opencode-0.0.0"),
  );
  h.signal("SIGHUP");
  await sleep(1000);
  expect(await probe()).toBe("v2");

  // A setup that fails: OpenCode re-runs the previous version and reports the failure.
  writeFileSync(
    path.join(directory, "probe.mjs"),
    probeSource("v4", 'return yield* Effect.die(new Error("setup broke"));'),
  );
  h.signal("SIGHUP");
  expect(
    await waitFor(
      async () => (await plugins(h, h.brainDirectory)).get("brain.probe")?.status === "failed",
    ),
  ).toBe(true);
  expect(await probe()).toBe("v2");

  // The next good release recovers.
  writeFileSync(path.join(directory, "probe.mjs"), probeSource("v5"));
  expect(await reload("v5")).toBe(true);
  expect((await plugins(h, h.brainDirectory)).get("brain.task")?.status).toBe("active");
});

test("reloading brain.task mid-turn keeps the turn's hold throughout", async () => {
  const { h, model, directory, newSession, prompt, active, releases } = brain;
  const id = await newSession();

  model.queue({ text: "slow", seconds: 6 });
  await prompt(id);
  expect(await waitFor(() => h.sprite.held())).toBe(true);

  const from = h.sprite.requests.length;

  // A new brain.task release: same plugin, different bytes.
  writeFileSync(
    path.join(directory, "task.mjs"),
    `${readFileSync(path.join(directory, "task.mjs"), "utf8")}\n// release 2\n`,
  );
  h.signal("SIGHUP");

  expect(
    await waitFor(() =>
      /Brain plugin registered[\s\S]*brain\.task[\s\S]*brain\.task ready/.test(
        h.output().slice(h.output().lastIndexOf("SIGHUP")),
      ),
    ),
  ).toBe(true);
  expect((await active()).includes(id)).toBe(true);
  expect(h.sprite.held()).toBe(true);

  // Nothing released the lease until the turn ended.
  expect(await waitFor(async () => !(await active()).includes(id))).toBe(true);
  expect(await waitFor(() => !h.sprite.held())).toBe(true);
  expect(releases(from)).toEqual({ deletes: 1, last: "DELETE /v1/self/keep-awake sprite" });
});
