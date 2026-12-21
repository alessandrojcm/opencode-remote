import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { holdName } from "../src/holds/task-holds.ts";
import {
  decode,
  Holds,
  rpc,
  startTurnBrain,
  type TurnBrain,
  waitFor,
} from "./brain-host-fixture.ts";

/** A turn holds the (fake) Sprite keep-awake lease until it ends. */

let brain: TurnBrain;

beforeAll(async () => {
  brain = await startTurnBrain();
}, 60000);

afterAll(async () => {
  await brain?.stop();
});

test("a running turn holds the Sprite's keep-awake lease, released when it ends", async () => {
  const { h, model, newSession, prompt, active } = brain;
  const id = await newSession();
  const task = holdName({ kind: "turn", id });

  model.queue({ text: "hello", seconds: 3 });
  await prompt(id);

  expect(await waitFor(() => h.sprite.held())).toBe(true);

  const holds = decode(Holds, (await rpc(h, "brain.task", "holds")).body);

  expect(holds.output.map((hold) => hold.task)).toContain(task);
  expect(await waitFor(async () => !(await active()).includes(id))).toBe(true);
  expect(await waitFor(() => !h.sprite.held())).toBe(true);
});
