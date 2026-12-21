import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { command, pidOf, startTurnBrain, type TurnBrain, waitFor } from "./brain-host-fixture.ts";

/** The crash sweep of Sandbox commands, with the turn's hold kept across the restart. */

let brain: TurnBrain;

beforeAll(async () => {
  brain = await startTurnBrain();
}, 60000);

afterAll(async () => {
  await brain?.stop();
});

test("a crash mid-command: the restart sweeps the old command before the turn resumes", async () => {
  const { h, model, newSession, prompt, active, releases } = brain;
  const id = await newSession();
  const marker = path.join(h.root, "ran-after-crash");

  model.queue({ tool: "shell", input: { command: `sleep 20; echo ran >> ${marker}` } });
  await prompt(id);

  // The command is running on the Sandbox: a pid file whose process is the `sleep 20` shell.
  const running = () =>
    existsSync(h.pidDirectory)
      ? readdirSync(h.pidDirectory).filter((file) =>
          /sleep 20/.test(command(pidOf(path.join(h.pidDirectory, file)))),
        )
      : [];

  expect(await waitFor(() => h.fake.calls().some((call) => call.line.includes("sleep 20")))).toBe(
    true,
  );
  expect(await waitFor(() => running().length > 0)).toBe(true);

  const [file] = running();
  const pid = pidOf(path.join(h.pidDirectory, file ?? ""));
  const from = h.sprite.requests.length;

  await h.crash();

  // The old command's session is gone and its pid file removed before the turn resumed.
  expect(command(pid)).toBe("");
  expect(existsSync(path.join(h.pidDirectory, file ?? ""))).toBe(false);
  expect(h.output()).toMatch(/swept earlier boots' Sandbox processes[\s\S]*killed: 1/);

  // The resumed turn ends; the lease was never released in between.
  expect(await waitFor(async () => !(await active()).includes(id), 30000)).toBe(true);
  expect(await waitFor(() => !h.sprite.held())).toBe(true);
  expect(releases(from)).toEqual({ deletes: 1, last: "DELETE /v1/self/keep-awake sprite" });
  expect(existsSync(marker)).toBe(false);
}, 90000);
