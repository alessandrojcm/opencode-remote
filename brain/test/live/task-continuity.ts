import { type ChildProcess, execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import { startFakeModel } from "../fake-model.ts";

/**
 * Opt-in live acceptance for ticket 32 on a disposable Brain Sprite (see
 * .scratch/remote-opencode/research/live-32-20261105.md). It runs ON the Brain as its own Sprite
 * Service, so no exec session keeps the Sprite awake, and drives the dogfood-shaped Brain Service
 * (`brain`, `bin/brain-service`) through its public seams: the Brain HTTP API and
 * `brain.task/holds` RPC, the real Sprite Tasks API (read-only GET listings), the Service
 * runtime, and the routed Sandbox over ssh. Turns use the offline fake model, so no provider is
 * involved. Phases:
 *
 * - control: a loopback stream to the fake model without a Task (does it hold the Sprite?);
 * - reload+crash: a slow text turn, a mid-turn `brain.task` reload (SIGHUP) and a SIGKILL of the
 *   server, sampling the Tasks API every second;
 * - sweep: a SIGKILL during a Sandbox `shell` command, with an in-band overlap canary;
 * - graceful: `sprite-env services restart` mid-turn (observed, not asserted);
 * - idle: no Task after the last turn, so the Sprite may pause.
 *
 * It writes `events.jsonl`, `tasks.jsonl` and `report.json` to LIVE32_OUT and then idles: a
 * Service that exits is restarted by the runtime, and a finished run must not repeat.
 */

const out = process.env.LIVE32_OUT ?? `${process.env.HOME}/live32`;
const sandbox = process.env.LIVE32_SANDBOX ?? "";
const project = process.env.LIVE32_PROJECT ?? "/projects/remote-opencode";
const service = process.env.LIVE32_SERVICE ?? "brain";
const config = `${process.env.HOME}/.config/remote-opencode-dogfood`;
const brainDirectory = "/srv/brain";
const origin = "http://127.0.0.1:4096";
const brainLog = `/.sprite/logs/services/${service}.log`;

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

mkdirSync(out, { recursive: true });

const report = path.join(out, "report.json");

if (existsSync(report)) {
  // A finished run never repeats after a Service restart.
  for (;;) await sleep(3_600_000);
}

const event = (name: string, data: Readonly<Record<string, Schema.Json>> = {}) => {
  const line = { at: now(), event: name, ...data };

  appendFileSync(path.join(out, "events.jsonl"), `${JSON.stringify(line)}\n`);
  console.log(JSON.stringify(line));
};

/** Evidence that serializes to JSON once undefined properties are dropped. */
type Evidence =
  | Schema.Json
  | undefined
  | readonly Evidence[]
  | { readonly [key: string]: Evidence };

/** Evidence as a JSON value (undefined properties dropped). */
const json = (value: Evidence) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(value));

const checks: { name: string; pass: boolean; detail: Schema.Json }[] = [];

const check = (name: string, pass: boolean, detail: Schema.Json = null) => {
  checks.push({ name, pass, detail });
  event("check", { name, pass, detail });
};

// ---- Sprite runtime -------------------------------------------------------------------------

const Task = Schema.Struct({ name: Schema.String, expires_at: Schema.String });

type Task = typeof Task.Type;

const TaskList = Schema.fromJsonString(Schema.Struct({ tasks: Schema.NullOr(Schema.Array(Task)) }));

/** The real Tasks API listing (read-only). */
const tasks = () =>
  new Promise<readonly Task[]>((resolve, reject) => {
    const call = request(
      { socketPath: "/.sprite/api.sock", path: "/v1/tasks", headers: { host: "sprite" } },
      (response) => {
        let body = "";

        response.on("data", (chunk: Buffer) => (body += chunk.toString()));
        response.on("end", () => {
          try {
            resolve(Schema.decodeUnknownSync(TaskList)(body).tasks ?? []);
          } catch (error) {
            reject(error);
          }
        });
      },
    );

    call.on("error", reject);
    call.setTimeout(5000, () => call.destroy(new Error("Tasks API timeout")));
    call.end();
  });

interface Sample {
  readonly at: number;
  readonly tasks: readonly Task[] | undefined;
}

const samples: Sample[] = [];

const sampler = setInterval(() => {
  const at = Date.now();

  void tasks().then(
    (listed) => {
      samples.push({ at, tasks: listed });
      appendFileSync(
        path.join(out, "tasks.jsonl"),
        `${JSON.stringify({ at: new Date(at).toISOString(), tasks: listed })}\n`,
      );
    },
    (error) => {
      samples.push({ at, tasks: undefined });
      event("tasks-api-error", { error: String(error) });
    },
  );
}, 1000);

/**
 * Every sample in [from, to]: was `task` listed with a future expiry each time, and did sampling
 * keep its 1 s pace? A gap means this VM was paused (the driver froze with it).
 */
const continuity = (task: string, from: number, to: number) => {
  const window = samples.filter((sample) => sample.at >= from && sample.at <= to);

  const missing = window.filter(
    (sample) =>
      !sample.tasks?.some(
        (listed) => listed.name === task && Date.parse(listed.expires_at) > sample.at,
      ),
  );

  const gaps = window.slice(1).map((sample, index) => sample.at - (window[index]?.at ?? sample.at));
  const maxGapMs = Math.max(0, ...gaps);
  const expected = Math.floor((to - from) / 1000);

  return {
    pass: missing.length === 0 && maxGapMs < 2500 && window.length >= expected * 0.9,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    samples: window.length,
    expected,
    missing: missing.map((sample) => new Date(sample.at).toISOString()),
    maxGapMs,
  };
};

/**
 * When the server logged releasing Session `id`'s turn hold (or `fallback`). The VM can pause
 * within a second of that release, so the driver may only notice the turn ended later.
 */
const holdReleasedAt = (id: string, fallback: number) => {
  const logged = [
    ...safeRead(brainLog).matchAll(
      /^(\S+) \[stdout\].*hold released \{ owner: \{ kind: 'turn', id: '([^']+)'/gm,
    ),
  ].findLast((match) => match[2] === id)?.[1];

  return Math.min(fallback, logged ? Date.parse(logged) : fallback);
};

/** The first sampling gap (a VM pause) that starts after `from`, if any. */
const pauseAfter = (from: number) => {
  const later = samples.filter((sample) => sample.at >= from);
  const index = later.findIndex((sample, i) => i > 0 && sample.at - (later[i - 1]?.at ?? 0) > 2500);

  if (index < 1) return null;

  const before = later[index - 1]?.at ?? from;

  return {
    pausedAfterMs: before - from,
    lastSample: new Date(before).toISOString(),
    resumed: new Date(later[index]?.at ?? before).toISOString(),
  };
};

const sh = async (line: string) =>
  (await run("bash", ["-c", line], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })).stdout.trim();

/** What `sprite-env services get` reports that this run reads. */
const ServiceInfo = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.Struct({
      status: Schema.String,
      pid: Schema.optional(Schema.Number),
      restart_count: Schema.optional(Schema.Number),
      started_at: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String),
    }),
  }),
);

const serviceInfo = async () =>
  Schema.decodeUnknownSync(ServiceInfo)(await sh(`sprite-env services get ${service}`));

/** Processes carrying `BRAIN_SERVICE_RUN` (any run, or `run`), from procfs. */
const runProcesses = (run?: string) =>
  readdirSync("/proc").flatMap((entry) => {
    if (!/^\d+$/.test(entry)) return [];

    try {
      const environ = readFileSync(`/proc/${entry}/environ`, "utf8").split("\0");
      const value = environ.find((line) => line.startsWith("BRAIN_SERVICE_RUN="))?.slice(18);

      if (!value || (run && value !== run)) return [];

      const command = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").join(" ").trim();

      return [{ pid: Number(entry), run: value, command }];
    } catch {
      return [];
    }
  });

const alive = (pid: number) =>
  existsSync(`/proc/${pid}`) && !/\) Z /.test(safeRead(`/proc/${pid}/stat`));

function safeRead(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** The Brain server (node) of the current Service run. */
const server = () => runProcesses().find((process) => /dist\/index\.mjs/.test(process.command));

const logFrom = (offset: number) => safeRead(brainLog).slice(offset);
const logLength = () => safeRead(brainLog).length;

// ---- Brain API ------------------------------------------------------------------------------

const password = readFileSync(`${config}/brain-password`, "utf8").trim();
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;

const api = async (method: string, pathname: string, directory = project, body?: Schema.Json) => {
  const headers = new Headers({ authorization, "x-opencode-directory": directory });

  if (body !== undefined) headers.set("content-type", "application/json");

  const response = await fetch(`${origin}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });

  return { status: response.status, text: await response.text() };
};

const decode = <A>(schema: Schema.Codec<A, string>, text: string) =>
  Schema.decodeUnknownSync(schema)(text);

const ActiveSessions = Schema.fromJsonString(
  Schema.Struct({ data: Schema.Record(Schema.String, Schema.Json) }),
);

const Holds = Schema.fromJsonString(
  Schema.Struct({
    output: Schema.Array(
      Schema.Struct({
        task: Schema.String,
        owner: Schema.Struct({ kind: Schema.String, id: Schema.String }),
      }),
    ),
  }),
);

const SessionCreated = Schema.fromJsonString(
  Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
);

const ready = async () => {
  try {
    return (await api("GET", "/api/info", brainDirectory)).status === 200;
  } catch {
    return false;
  }
};

const waitFor = async (check: () => boolean | Promise<boolean>, ms: number) => {
  const deadline = Date.now() + ms;

  while (Date.now() < deadline) {
    try {
      if (await check()) return true;
    } catch {}

    await sleep(500);
  }

  return false;
};

const active = async () =>
  Object.keys(decode(ActiveSessions, (await api("GET", "/api/session/active")).text).data);

const holds = async () =>
  decode(
    Holds,
    (await api("POST", "/api/rpc/brain.task/holds", brainDirectory, { input: {} })).text,
  ).output;

const newSession = async () =>
  decode(
    SessionCreated,
    (await api("POST", "/api/session", project, { location: { directory: project } })).text,
  ).data.id;

const prompt = (id: string) => api("POST", `/api/session/${id}/prompt`, project, { text: "go" });

/** The Sprite Task `brain.task` holds for Session `id`, as its RPC reports it. */
const turnTask = async (id: string) => {
  let task: string | undefined;

  await waitFor(async () => {
    task = (await holds()).find((hold) => hold.owner.kind === "turn" && hold.owner.id === id)?.task;

    return task !== undefined;
  }, 30000);

  if (!task) throw new Error(`no turn hold for ${id}`);

  return task;
};

// ---- Sandbox (plain ssh, separate from the Brain's ControlMaster) ----------------------------

/** ssh to the Sandbox on its own connection, never through the Brain's ControlMaster. */
const separateSsh = [
  "-F",
  `${config}/ssh-config`,
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  sandbox,
];

const sandboxSsh = async (line: string) =>
  (await run("ssh", [...separateSsh, line], { encoding: "utf8" })).stdout
    .trim()
    .split("\n")
    .filter((line) => !/^bash: .*bind|warning: line editing/.test(line))
    .join("\n");

/** Sandbox processes the Brain recorded, as `<pid file> <pid> <start time>` lines. */
const pidFiles = () =>
  sandboxSsh(
    'for f in /tmp/oc-spawn/*; do [ -f "$f" ] && echo "$(basename "$f") $(cat "$f")"; done',
  );

/** The Brain's ControlMaster pid on the shared ControlPath, or 0 when none runs. */
const controlMaster = () =>
  run("ssh", ["-F", `${config}/ssh-config`, "-O", "check", sandbox], { encoding: "utf8" }).then(
    ({ stdout, stderr }) => Number(/pid=(\d+)/.exec(`${stdout}${stderr}`)?.[1] ?? 0),
    () => 0,
  );

/** Child processes this driver must stop however it ends. */
const children = new Set<ChildProcess>();

// ---- Phases ---------------------------------------------------------------------------------

const model = await startFakeModel();

async function setup() {
  mkdirSync(`${config}/opencode`, { recursive: true });
  writeFileSync(`${config}/opencode/opencode.json`, JSON.stringify(model.config(), null, 2));

  const before = await serviceInfo();

  await sh(`sprite-env services restart ${service} --no-stream`);
  check("setup: Brain ready with the fake model config", await waitFor(ready, 120000), {
    before,
    after: await serviceInfo(),
  });
  check("setup: no Task held before the first turn", (await tasks()).length === 0, await tasks());
}

/** A loopback stream to the fake model with no Task held: the local poller watches the status. */
async function control() {
  event("control:start", { seconds: 90, tasks: await tasks() });
  model.queue({ text: "control", seconds: 90 });

  const started = Date.now();

  const response = await fetch(`${model.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tools: [{ type: "function" }] }),
  }).catch(() => undefined);

  await response?.text().catch(() => undefined);

  event("control:end", { wallMs: Date.now() - started, tasks: await tasks() });
}

async function reloadAndCrash() {
  const id = await newSession();
  const offset = logLength();

  model.queue({ text: "slow-a", seconds: 150 }, { text: "resumed-a", seconds: 40 });
  await prompt(id);

  const task = await turnTask(id);

  const held = await waitFor(
    async () => (await tasks()).some((listed) => listed.name === task),
    30000,
  );

  const start = Date.now();

  check("reload+crash: brain.task/holds and the real Tasks API list the turn's Task", held, {
    id,
    task,
  });
  event("reload+crash:turn", { id, task });

  await sleep(20000);

  // A new brain.task release: same plugin, different bytes, then SIGHUP through the wrapper.
  const plugin = `${process.env.HOME}/remote-opencode-runtime/brain/dist/brain-plugins/task.mjs`;

  appendFileSync(plugin, `\n// live32 release ${Date.now()}\n`);

  // The wrapper is the server's parent (the runtime's reported pid can be stale).
  const wrapper = Number(
    /^PPid:\s+(\d+)/m.exec(safeRead(`/proc/${server()?.pid ?? 0}/status`))?.[1] ?? 0,
  );

  if (wrapper <= 1) throw new Error("no brain-service wrapper to signal");
  const reloadOffset = logLength();

  process.kill(wrapper, "SIGHUP");
  event("reload:sighup", { wrapper });

  const reloaded = await waitFor(
    () =>
      /Brain plugin registered[\s\S]*brain\.task[\s\S]*brain\.task ready/.test(
        logFrom(reloadOffset),
      ),
    60000,
  );

  check("reload: brain.task re-registered and ready mid-turn", reloaded);
  check("reload: the turn is still executing", (await active()).includes(id));
  check(
    "reload: the Task is still listed",
    (await tasks()).some((listed) => listed.name === task),
  );

  await sleep(20000);

  const before = await serviceInfo();
  const killed = server();

  if (!killed) throw new Error("no Brain server process to crash");

  process.kill(killed.pid, "SIGKILL");

  const crashedAt = Date.now();

  event("crash:sigkill", { server: killed, service: before });

  const back = await waitFor(async () => (await ready()) && server()?.run !== killed.run, 120000);

  check(
    "crash: the Service came back with a new run",
    back,
    json({
      after: await serviceInfo(),
      run: server()?.run,
      downMs: Date.now() - crashedAt,
    }),
  );

  const resumed = await waitFor(async () => (await active()).includes(id), 60000);

  check("crash: the interrupted turn resumed", resumed);

  const ended = await waitFor(async () => !(await active()).includes(id), 240000);
  const endedAt = Date.now();

  check("reload+crash: the turn ended", ended);

  const released = await waitFor(
    async () => !(await tasks()).some((listed) => listed.name === task),
    30000,
  );

  const releasedAt = Date.now();

  check(
    "reload+crash: the Task is released promptly after the turn (no linger)",
    released && releasedAt - endedAt < 15000,
    {
      releaseLagMs: releasedAt - endedAt,
    },
  );

  const span = continuity(task, start, holdReleasedAt(id, endedAt) - 1000);

  check(
    "reload+crash: the Task was listed at every 1 s sample, with no VM pause, until the turn ended",
    span.pass,
    span,
  );
  event("reload+crash:log", {
    log: logFrom(offset)
      .split("\n")
      .filter((line) => /hold|brain\.task|Brain plugin|swept|server exited|listening/.test(line)),
  });
}

async function sweep() {
  const id = await newSession();
  const canary = "/tmp/live32-canary";
  const lock = "/tmp/live32-lock";

  await sandboxSsh(`rm -f ${canary} ${lock}`);

  const command = [
    `if [ -s ${lock} ] && kill -0 "$(cat ${lock})" 2>/dev/null; then echo "OVERLAP $$ $(cat ${lock})" >> ${canary}; fi`,
    `echo $$ > ${lock}`,
    `echo "start $$ $(date +%s%N)" >> ${canary}`,
    "sleep 45",
    `echo "end $$ $(date +%s%N)" >> ${canary}`,
    `rm -f ${lock}`,
  ].join("; ");

  model.queue(
    { tool: "shell", input: { command } },
    { tool: "shell", input: { command } },
    { text: "done" },
  );

  // A long-lived Sandbox ssh owned by this driver, not the Brain: the wrapper must leave it alone.
  const bystander = execFile("ssh", [...separateSsh, "sleep 900"], () => {});

  children.add(bystander);

  try {
    await sweepWith(id, bystander, canary);
  } finally {
    bystander.kill();
    children.delete(bystander);
  }
}

/** The sweep phase, once the driver's bystander ssh is running. */
async function sweepWith(id: string, bystander: ChildProcess, canary: string) {
  await prompt(id);

  const task = await turnTask(id);

  const started = await waitFor(
    async () => /^start /m.test(await sandboxSsh(`cat ${canary} 2>/dev/null`)),
    90000,
  );

  check("sweep: the canary command started on the Sandbox", started);

  const first = /^start (\d+) /m.exec(await sandboxSsh(`cat ${canary}`))?.[1];

  const recorded = await pidFiles();

  await sleep(3000);

  const before = await serviceInfo();
  const killed = server();

  if (!killed) throw new Error("no Brain server process to crash");

  const leftovers = runProcesses(killed.run);
  const offset = logLength();

  const masterPid = await controlMaster();

  event("sweep:before-crash", {
    detail: json({
      first,
      pidFiles: recorded,
      leftovers,
      service: before,
      bystander: bystander.pid,
    }),
  });
  check(
    // The master rewrites its environ for its process title, so it shows no BRAIN_SERVICE_RUN.
    "sweep: before the crash a ControlMaster runs and the Brain run owns its sprite proxy",
    masterPid > 0 && leftovers.some((process) => /sprite proxy/.test(process.command)),
    json({
      master: masterPid,
      processes: leftovers.map((process) => `${process.pid} ${process.command.slice(0, 100)}`),
    }),
  );

  process.kill(killed.pid, "SIGKILL");

  const crashedAt = Date.now();

  event("sweep:sigkill", { server: killed });

  const cleared = await waitFor(
    () => leftovers.every((process) => !alive(process.pid)) && !alive(masterPid),
    30000,
  );

  check("wrapper: every process of the crashed run and the ControlMaster are gone", cleared, {
    masterAlive: alive(masterPid),
    remaining: leftovers.filter((process) => alive(process.pid)),
    afterMs: Date.now() - crashedAt,
  });
  check(
    "wrapper: the driver's own ssh to the Sandbox survived",
    bystander.pid !== undefined && alive(bystander.pid),
  );

  const back = await waitFor(async () => (await ready()) && server()?.run !== killed.run, 120000);
  const after = await serviceInfo();

  check("wrapper: the Service restarted after the crash", back, { before, after });
  check(
    "wrapper: the log reports the leftover kill",
    /brain-service: server exited \(137\); killed [1-9]\d* leftover process/.test(logFrom(offset)),
    logFrom(offset)
      .split("\n")
      .filter((line) => /brain-service:/.test(line)),
  );
  check(
    "sweep: the boot swept one earlier-boot Sandbox session",
    /swept earlier boots' Sandbox processes[\s\S]*killed[^\d]*1\b/.test(logFrom(offset)),
    logFrom(offset)
      .split("\n")
      .filter((line) => /swept|could not sweep/.test(line)),
  );

  const firstDead = first
    ? (await sandboxSsh(`kill -0 ${first} 2>/dev/null && echo alive || echo dead`)) === "dead"
    : false;

  check(
    "sweep: the interrupted command's process is dead on the Sandbox",
    firstDead,
    json({ first }),
  );

  const ended = await waitFor(async () => !(await active()).includes(id), 240000);
  const endedAt = Date.now();

  check("sweep: the resumed turn ended", ended);

  const released = await waitFor(
    async () => !(await tasks()).some((listed) => listed.name === task),
    30000,
  );

  check("sweep: the Task was released after the turn", released, { lagMs: Date.now() - endedAt });

  const lines = (await sandboxSsh(`cat ${canary}`)).split("\n").filter(Boolean);

  check(
    "sweep: no OVERLAP in the canary",
    !lines.some((line) => line.startsWith("OVERLAP")),
    lines,
  );
  check(
    "sweep: the interrupted command never finished",
    !lines.some((line) => line === `end ${first}` || line.startsWith(`end ${first} `)),
    lines,
  );
  const span = continuity(task, crashedAt - 3000, holdReleasedAt(id, endedAt) - 1000);

  check(
    "sweep: the Task was listed at every 1 s sample, with no VM pause, through the crash",
    span.pass,
    span,
  );
  event("sweep:canary", {
    lines,
    pidFilesAfter: await sandboxSsh("ls /tmp/oc-spawn 2>/dev/null | wc -l"),
  });
}

/**
 * A graceful Service restart (`sprite-env services restart`) during a Sandbox command: the old
 * server's teardown stops the command over ssh, which can start a ControlMaster and proxy after
 * the runtime already stopped the wrapper.
 */
async function graceful() {
  const id = await newSession();
  const offset = logLength();

  model.queue(
    { tool: "shell", input: { command: "sleep 25; echo graceful >> /tmp/live32-graceful" } },
    { text: "resumed-g", seconds: 5 },
  );
  await sandboxSsh("rm -f /tmp/live32-graceful");
  await prompt(id);

  const task = await turnTask(id);

  await waitFor(async () => (await pidFiles()) !== "", 60000);
  await sleep(5000);

  const restartedAt = Date.now();

  event("graceful:restart", { service: await serviceInfo() });
  await sh(`sprite-env services restart ${service} --no-stream`);
  await waitFor(ready, 120000);

  const resumed = await waitFor(async () => (await active()).includes(id), 30000);
  const ended = await waitFor(async () => !(await active()).includes(id), 180000);
  const endedAt = Date.now();

  const released = await waitFor(
    async () => !(await tasks()).some((listed) => listed.name === task),
    30000,
  );

  const span = continuity(task, restartedAt - 2000, holdReleasedAt(id, endedAt) - 1000);

  check("graceful: the turn resumed after `services restart`", resumed);
  check("graceful: the turn ended and its Task was released", ended && released);
  check(
    "graceful: the Task was listed at every 1 s sample, with no VM pause, through the restart",
    span.pass,
    span,
  );
  event("graceful:log", {
    log: logFrom(offset)
      .split("\n")
      .filter((line) => /hold|brain\.task|brain-service:|listening|interrupt|swept/.test(line)),
    runs: runProcesses().map(
      (process) => `${process.pid} ${process.run} ${process.command.slice(0, 80)}`,
    ),
    master: await controlMaster(),
  });

  return endedAt;
}

/**
 * A crash after the graceful restart: every process of any earlier run, and the ControlMaster,
 * must be gone, so the runtime can restart the Service (ticket 24's hazard).
 */
async function crashAfterGraceful() {
  const id = await newSession();

  model.queue({ tool: "shell", input: { command: "sleep 40" } }, { text: "done" });
  await prompt(id);

  const task = await turnTask(id);

  await waitFor(async () => (await pidFiles()) !== "", 60000);
  await sleep(3000);

  const killed = server();

  if (!killed) throw new Error("no Brain server process to crash");

  const before = runProcesses();
  const master = await controlMaster();
  const offset = logLength();

  event("after-graceful:before-crash", {
    master,
    runs: before.map((process) => `${process.pid} ${process.run} ${process.command.slice(0, 80)}`),
  });
  process.kill(killed.pid, "SIGKILL");

  const crashedAt = Date.now();

  const cleared = await waitFor(
    () => before.every((process) => !alive(process.pid)) && (master === 0 || !alive(master)),
    30000,
  );

  check(
    "after-graceful crash: every BRAIN_SERVICE_RUN process and the ControlMaster are gone",
    cleared,
    json({
      master,
      masterAlive: master !== 0 && alive(master),
      remaining: before.filter((process) => alive(process.pid)).map((process) => process.pid),
      afterMs: Date.now() - crashedAt,
    }),
  );

  const back = await waitFor(async () => (await ready()) && server()?.run !== killed.run, 180000);

  check(
    "after-graceful crash: the Service restarted",
    back,
    json({
      downMs: Date.now() - crashedAt,
      service: await serviceInfo(),
      log: logFrom(offset)
        .split("\n")
        .filter((line) => /brain-service:|listening|swept/.test(line)),
    }),
  );

  const ended = await waitFor(async () => !(await active()).includes(id), 240000);
  const endedAt = Date.now();
  const span = continuity(task, crashedAt - 3000, holdReleasedAt(id, endedAt) - 1000);

  check("after-graceful crash: the resumed turn ended", ended);
  check(
    "after-graceful crash: the Task was listed at every 1 s sample, with no VM pause",
    span.pass,
    span,
  );

  return endedAt;
}

try {
  if (!sandbox) throw new Error("LIVE32_SANDBOX is required");

  event("start", { node: process.version, sandbox, project });
  await setup();
  await reloadAndCrash();
  await sweep();

  await graceful();

  const lastTurn = await crashAfterGraceful();

  // Nothing else holds the Sprite: once the last Task is gone it may pause (the local poller
  // wakes it again with a short exec).
  await sleep(60000);

  const idle = pauseAfter(lastTurn);

  check("idle: the VM paused after the last Task was released", idle !== null, idle);

  const controlFrom = Date.now();

  await control();

  const controlPause = pauseAfter(controlFrom);

  check(
    "control: an open loopback model stream without a Task does not keep the VM running",
    controlPause !== null,
    controlPause,
  );
} catch (error) {
  check("driver completed", false, String(error instanceof Error ? error.stack : error));
} finally {
  clearInterval(sampler);

  for (const child of children) child.kill();

  writeFileSync(
    report,
    JSON.stringify({ at: now(), pass: checks.every((c) => c.pass), checks }, null, 2),
  );
  event("done", { pass: checks.every((c) => c.pass) });
  await model.close().catch(() => undefined);
}

for (;;) await sleep(3_600_000);
