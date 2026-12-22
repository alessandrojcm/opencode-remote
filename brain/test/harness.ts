import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Schema } from "effect";
import { createFakeSsh, type FakeSsh } from "./fake-ssh.ts";
import { fakeKeepAwakeSocket } from "./fake-keep-awake-socket.ts";
import { packFsAgent } from "./fs-agent-package.ts";

/** Sandboxes install the workspace agent's tarball, not the registry package (tests run offline). */
let fsAgentTarball: string | undefined;

export interface Harness {
  readonly root: string;
  readonly projects: { readonly a: string; readonly b: string };
  readonly fake: FakeSsh;
  /** The Brain's RPC Location (stands in for `/srv/brain`). */
  readonly brainDirectory: string;
  /** Where the fake Sandboxes' processes record their pids. */
  readonly pidDirectory: string;
  /** The fake Sprite runtime socket whose keep-awake lease the Brain holds. */
  readonly sprite: ReturnType<typeof fakeKeepAwakeSocket>;
  /** Signals the running Brain process. */
  readonly signal: (signal: NodeJS.Signals) => void;
  /** Kills the Brain with SIGKILL (a crash) and boots it again on the same directories. */
  readonly crash: () => Promise<void>;
  readonly url: () => string;
  readonly output: () => string;
  readonly request: (
    method: string,
    pathname: string,
    options?: {
      readonly directory?: string;
      readonly body?: Schema.Json;
      readonly auth?: boolean;
      /** Basic auth with this password instead of the Brain's. */
      readonly password?: string;
    },
  ) => Promise<{ readonly status: number; readonly body: Schema.Json; readonly text: string }>;
  /** Stops the Brain and boots it again on the same directories and routes. */
  readonly restart: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

const PASSWORD = "integration-31";

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/**
 * Two git Projects with distinct remotes, so they resolve to distinct OpenCode Project IDs.
 * (A fixture helper that writes repositories, not a seam constructor.)
 */
function makeProject(root: string, name: string) {
  const directory = path.join(root, "projects", "o", name);

  mkdirSync(directory, { recursive: true });
  git(directory, "init", "-q", "-b", "main");
  git(directory, "config", "user.email", "test@example.com");
  git(directory, "config", "user.name", "Test");
  git(directory, "remote", "add", "origin", `https://github.com/o/${name}.git`);
  writeFileSync(path.join(directory, "README.md"), `hello ${name}\n`);
  writeFileSync(path.join(directory, "AGENTS.md"), `Project ${name} instructions.\n`);
  git(directory, "add", ".");
  git(directory, "commit", "-q", "-m", "init");

  return directory;
}

/**
 * Starts the emitted Brain with isolated XDG directories, two routed Projects and the fake ssh
 * on PATH. Nothing from the User's own OpenCode configuration or data is used.
 */
export async function startHarness(
  setup: (projects: { a: string; b: string; root: string }) => void = () => {},
  options: {
    readonly env?: Readonly<Record<string, string>>;
    /** Sees the Brain's accumulated output as it arrives, including before it listens. */
    readonly onOutput?: (output: string) => void;
  } = {},
): Promise<Harness> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "brain-31-")));
  const fake = createFakeSsh();
  const projects = { a: makeProject(root, "a"), b: makeProject(root, "b") };
  const brainDirectory = path.join(root, "srv", "brain");
  const pidDirectory = path.join(root, "pids");
  const sprite = fakeKeepAwakeSocket(path.join(root, "sprite-api.sock"));

  fsAgentTarball ??= packFsAgent().spec;

  await sprite.listen();
  setup({ ...projects, root });

  const routes = path.join(root, "routes.json");

  writeFileSync(
    routes,
    JSON.stringify({
      // The fake Sandboxes run on this disk, so plugin directories are already in place.
      pluginMirror: "none",
      sandboxes: { "sbx-a": {}, "sbx-b": {} },
      routes: [
        { prefix: projects.a, sandbox: "sbx-a" },
        { prefix: projects.b, sandbox: "sbx-b" },
      ],
    }),
  );

  let output = "";
  let child: ChildProcess | undefined;
  let url = "";

  /** Starts the emitted Brain on this root and resolves with its URL once it listens. */
  const boot = () => {
    const started: ChildProcess = spawn(
      process.execPath,
      [path.resolve(import.meta.dirname, "../dist/index.mjs")],
      {
        cwd: root,
        env: {
          ...process.env,
          ...fake.env,
          HOME: path.join(root, "home"),
          XDG_CONFIG_HOME: path.join(root, "config"),
          XDG_DATA_HOME: path.join(root, "data"),
          XDG_STATE_HOME: path.join(root, "state"),
          XDG_CACHE_HOME: path.join(root, "cache"),
          OPENCODE_DISABLE_MODELS_FETCH: "1",
          SHELL: "/bin/sh",
          BRAIN_PASSWORD: PASSWORD,
          BRAIN_ROUTES: routes,
          BRAIN_DIRECTORY: brainDirectory,
          BRAIN_PID_DIRECTORY: pidDirectory,
          BRAIN_SPRITE_API: path.join(root, "sprite-api.sock"),
          BRAIN_FS_AGENT_PACKAGE: fsAgentTarball,
          // The project picker's root is made at boot; never the host's `/projects`.
          BRAIN_PROJECTS_ROOT: path.join(root, "picker"),
          PORT: "0",
          ...options.env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    child = started;

    const from = output.length;

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Brain did not start:\n${output}`)), 30000);

      const read = (chunk: Buffer) => {
        output += chunk.toString();
        options.onOutput?.(output);

        const found = /Brain listening at (http:\/\/[^\s]+)/.exec(output.slice(from))?.[1];

        if (found) {
          clearTimeout(timer);
          resolve(found);
        }
      };

      started.stdout?.on("data", read);
      started.stderr?.on("data", read);

      started.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Brain exited with ${code}:\n${output}`));
      });
    });
  };

  const halt = async (signal: NodeJS.Signals = "SIGTERM") => {
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");

      child.kill(signal);
      await exited;
    }
  };

  url = await boot();

  const authorization = `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`;

  return {
    root,
    projects,
    fake,
    brainDirectory,
    pidDirectory,
    sprite,
    signal: (signal) => child?.kill(signal),
    crash: async () => {
      await halt("SIGKILL");
      url = await boot();
    },
    url: () => url,
    output: () => output,
    request: async (method, pathname, options = {}) => {
      const headers = new Headers();

      if (options.password !== undefined)
        headers.set(
          "authorization",
          `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`,
        );
      else if (options.auth !== false) headers.set("authorization", authorization);

      if (options.directory) headers.set("x-opencode-directory", options.directory);

      const init: RequestInit = { method, headers };

      if (options.body !== undefined) {
        headers.set("content-type", "application/json");
        init.body = JSON.stringify(options.body);
      }

      const response = await fetch(new URL(pathname, url), init);

      const text = await response.text();
      let body: Schema.Json = text;

      try {
        body = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(text);
      } catch {}

      return { status: response.status, body, text };
    },
    restart: async () => {
      await halt();
      url = await boot();
    },
    stop: async () => {
      await halt();
      await sprite.close();

      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    },
  };
}

export function read(file: string) {
  return readFileSync(file, "utf8");
}
