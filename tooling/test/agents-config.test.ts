import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Option, Schema } from "effect";
import { afterEach, expect, test } from "vite-plus/test";
import { startFakeModel } from "../../brain/test/fake-model.ts";
import {
  agentsDirectory,
  agentsHead,
  agentsRepository,
  agentsRevisionFile,
  agentsSyncScript,
  brainOpencodeConfig,
  brainOpencodeDirectory,
  defaultAgentsRepository,
  syncAgentsConfig,
  trySyncAgentsConfig,
} from "../deploy/agents-config.ts";
import { configDirectory, home, quote, settings, type Command } from "../deploy/bootstrap.ts";

/** The fields these checks read from OpenCode's list endpoints (`{ data: [...] }`). */
const Item = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Struct({ type: Schema.String })),
  state: Schema.optional(Schema.Struct({ status: Schema.String })),
});

const Listing = Schema.Struct({ data: Schema.Array(Item) });

const Created = Schema.Struct({ data: Schema.Struct({ id: Schema.String }) });

/** A tool as an OpenAI-compatible chat completions request offers it. */
const OfferedTool = Schema.Struct({ function: Schema.Struct({ name: Schema.String }) });

const roots: string[] = [];
const selected = settings({ organization: "example-sprites-2", brain: "brain-main" });

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const gitEnvironment = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

/**
 * A fake Brain home: an agents-config upstream (a local repository standing in for GitHub) and
 * stub `mise`/`flock` on PATH. The mise stub logs its calls, fails a step when asked, and does
 * what the real steps leave behind: `dotagents install` generates the agents, `bun install`
 * `node_modules`.
 */
function brainHome() {
  const root = mkdtempSync(path.join(os.tmpdir(), "agents-config-"));
  roots.push(root);
  const bin = path.join(root, ".local", "bin");
  const upstream = path.join(root, "upstream");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "flock"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    path.join(bin, "mise"),
    [
      "#!/bin/sh",
      `echo "$*" >> ${quote(path.join(root, "mise.log"))}`,
      `if [ -e ${quote(path.join(root, "fail"))} ] && [ "$*" = "$(cat ${quote(path.join(root, "fail"))})" ]; then exit 1; fi`,
      'case "$*" in',
      // Like dotagents, it also re-resolves skills and rewrites the committed lock.
      '  "exec -- dotagents install") mkdir -p opencode/agents && printf -- "---\\ndescription: personal agent\\nmode: subagent\\n---\\nHello\\n" > opencode/agents/personal.md && echo refreshed >> agents.lock ;;',
      '  "exec -- bun install --frozen-lockfile") mkdir -p node_modules ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o700 },
  );

  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(upstream, file)), { recursive: true });
    writeFileSync(path.join(upstream, file), content);
  };

  const git = (...args: string[]) =>
    execFileSync("git", ["-C", upstream, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...gitEnvironment },
    }).trim();

  mkdirSync(upstream);
  git("init", "--quiet", "--initial-branch=main");
  write("mise.toml", '[tools]\nbun = "latest"\n');
  write("agents.lock", "# lock\n");
  write(
    "opencode/opencode.jsonc",
    JSON.stringify({
      plugins: ["./plugins/session-retro"],
      instructions: ["{env:HOME}/.config/opencode/instructions/personal.md"],
      mcp: { servers: { browse: { type: "local", command: ["/nonexistent/browse", "mcp"] } } },
    }),
  );
  // As the real plugins: runtime-neutral (node: APIs, explicit `.ts` relative imports), so the
  // Brain's Node loads them. This one registers the real plugin's direct `report_issue` tool.
  write(
    "opencode/plugins/session-retro/index.ts",
    [
      'import { DatabaseSync } from "node:sqlite";',
      'import { Plugin } from "@opencode/plugin/effect";',
      'import { Effect, Schema } from "effect";',
      "export default Plugin.define({",
      '  id: "session-retro",',
      "  effect: (ctx) =>",
      "    Effect.gen(function* () {",
      '      new DatabaseSync(":memory:").close();',
      "      yield* ctx.tool.transform((draft) => {",
      "        draft.add({",
      '          name: "report_issue",',
      '          description: "Report harness friction.",',
      "          input: Schema.Struct({ what_happened: Schema.String }),",
      "          options: { codemode: false },",
      '          execute: () => Effect.succeed({ content: "Recorded", metadata: {} }),',
      "        });",
      "      });",
      "    }),",
      "});",
      "",
    ].join("\n"),
  );
  write("opencode/plugins/git-guardian/policy.ts", "export const policy = 1;\n");
  write(
    "opencode/plugins/git-guardian/index.ts",
    [
      'import { Plugin } from "@opencode/plugin";',
      'import { policy } from "./policy.ts";',
      'export default Plugin.define({ id: "git-guardian", async setup() { void policy; } });',
      "",
    ].join("\n"),
  );
  write("opencode/commands/personal-cmd.md", "---\ndescription: personal command\n---\nDo it\n");
  write("opencode/instructions/personal.md", "Personal instruction\n");
  write(
    "skills/personal-skill/SKILL.md",
    "---\nname: personal-skill\ndescription: A skill\n---\nUse it\n",
  );
  git("add", "-A");
  git("commit", "--quiet", "-m", "initial");

  const commit = (change: () => void) => {
    change();
    git("add", "-A");
    git("commit", "--quiet", "-m", "change");

    return git("rev-parse", "HEAD");
  };

  /** The Brain's Config repo state (`/srv/brain/config-state` on the Brain). */
  const configState = path.join(root, "config-state");

  /** Runs the sync script as the Brain would, with the fake home in place of the Sprite's. */
  const sync = () =>
    spawnSync("bash", ["-c", agentsSyncScript(upstream, configState).replaceAll(home, root)], {
      encoding: "utf8",
      env: { ...process.env, ...gitEnvironment, HOME: root },
    });

  const local = (file: string) => file.replaceAll(home, root);
  const brainConfig = local(brainOpencodeDirectory);
  const checkout = local(agentsDirectory);

  const head = () =>
    execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

  const fail = (step: string) => writeFileSync(path.join(root, "fail"), step);

  return {
    root,
    configState,
    upstream,
    brainConfig,
    checkout,
    write,
    commit,
    sync,
    local,
    head,
    fail,
    upstreamHead: () => git("rev-parse", "HEAD"),
  };
}

test("the first sync clones, runs the headless bootstrap and wires the config beside the Brain's own", () => {
  const brain = brainHome();
  mkdirSync(path.join(brain.brainConfig, "blueprints"), { recursive: true });
  writeFileSync(path.join(brain.brainConfig, "blueprints", "web.kdl"), "");
  // The Brain Sprite's stock ~/.config/opencode is an empty directory.
  mkdirSync(path.join(brain.root, ".config", "opencode"), { recursive: true });

  const result = brain.sync();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n").at(-1)).toBe(`synced ${brain.upstreamHead()}`);
  expect(readFileSync(brain.local(agentsRevisionFile), "utf8")).toBe(`${brain.upstreamHead()}\n`);

  expect(readFileSync(path.join(brain.root, "mise.log"), "utf8").trim().split("\n")).toEqual([
    "trust --quiet mise.toml",
    "install --yes",
    "exec -- dotagents install",
    "exec -- bun install --frozen-lockfile",
  ]);

  expect(readlinkSync(path.join(brain.root, ".config", "opencode"))).toBe("../.agents/opencode");

  for (const name of ["opencode.jsonc", "plugins", "commands", "instructions", "agents"])
    expect(readlinkSync(path.join(brain.brainConfig, name))).toBe(
      path.join(brain.checkout, "opencode", name),
    );

  expect(lstatSync(path.join(brain.brainConfig, "blueprints")).isSymbolicLink()).toBe(false);
  expect(existsSync(path.join(brain.brainConfig, "blueprints", "web.kdl"))).toBe(true);
  expect(JSON.parse(readFileSync(path.join(brain.brainConfig, "opencode.json"), "utf8"))).toEqual(
    JSON.parse(JSON.stringify(brainOpencodeConfig()).replaceAll(home, brain.root)),
  );
});

test("dotagents' agents.lock rewrite never blocks the next fast-forward; other local edits still do", () => {
  const brain = brainHome();
  const lock = path.join(brain.checkout, "agents.lock");
  expect(brain.sync().status).toBe(0);
  expect(readFileSync(lock, "utf8")).toBe("# lock\nrefreshed\n");

  // Upstream changes the lock too, which the dirty copy would otherwise refuse to fast-forward.
  const next = brain.commit(() => brain.write("agents.lock", "# lock v2\n"));
  const result = brain.sync();
  expect(result.status, result.stderr).toBe(0);
  expect(brain.head()).toBe(next);
  expect(readFileSync(lock, "utf8")).toBe("# lock v2\nrefreshed\n");

  // A User edit to another tracked file that upstream also changes still blocks the sync.
  writeFileSync(path.join(brain.checkout, "mise.toml"), "# local edit\n");
  brain.commit(() => brain.write("mise.toml", '[tools]\nbun = "1"\n'));
  expect(brain.sync().status).not.toBe(0);
  expect(brain.head()).toBe(next);
  expect(readFileSync(path.join(brain.checkout, "mise.toml"), "utf8")).toBe("# local edit\n");
});

test("a resync fast-forwards, links new entries, drops links to removed ones and keeps the Brain's", () => {
  const brain = brainHome();
  expect(brain.sync().status).toBe(0);
  mkdirSync(path.join(brain.brainConfig, "themes"));

  const next = brain.commit(() => {
    rmSync(path.join(brain.upstream, "opencode", "commands"), { recursive: true });
    brain.write("opencode/themes/dark.json", "{}");
    brain.write("opencode/tools/tool.ts", "export {};\n");
  });

  const result = brain.sync();
  expect(result.status, result.stderr).toBe(0);
  expect(brain.head()).toBe(next);
  expect(readFileSync(brain.local(agentsRevisionFile), "utf8")).toBe(`${next}\n`);
  expect(existsSync(path.join(brain.brainConfig, "commands"))).toBe(false);
  expect(readlinkSync(path.join(brain.brainConfig, "tools"))).toBe(
    path.join(brain.checkout, "opencode", "tools"),
  );
  // A directory the Brain already has is never linked over.
  expect(lstatSync(path.join(brain.brainConfig, "themes")).isSymbolicLink()).toBe(false);
  expect(result.stderr).toContain("Keeping the Brain's own themes");
});

test("a failed step restores the previous checkout, links and record", () => {
  const brain = brainHome();
  expect(brain.sync().status).toBe(0);
  const previous = brain.head();
  const links = () => readlinkSync(path.join(brain.brainConfig, "commands"));
  const linked = links();

  brain.commit(() => {
    rmSync(path.join(brain.upstream, "opencode", "commands"), { recursive: true });
    brain.write("opencode/extra/file.md", "x");
  });

  for (const step of ["install --yes", "exec -- dotagents install"]) {
    brain.fail(step);
    const result = brain.sync();
    expect(result.status).not.toBe(0);
    expect(brain.head()).toBe(previous);
    expect(readFileSync(brain.local(agentsRevisionFile), "utf8")).toBe(`${previous}\n`);
    expect(links()).toBe(linked);
    expect(existsSync(path.join(brain.brainConfig, "extra"))).toBe(false);
  }
});

test("a failed first sync removes its clone and records nothing", () => {
  const brain = brainHome();
  brain.fail("exec -- bun install --frozen-lockfile");

  expect(brain.sync().status).not.toBe(0);
  expect(existsSync(brain.checkout)).toBe(false);
  expect(existsSync(brain.local(agentsRevisionFile))).toBe(false);
  expect(existsSync(path.join(brain.brainConfig, "opencode.jsonc"))).toBe(false);
});

test("a failed first sync leaves no dangling ~/.config/opencode link", () => {
  const link = (brain: ReturnType<typeof brainHome>) =>
    path.join(brain.root, ".config", "opencode");

  // The clone itself fails: the link is never made.
  const unreachable = brainHome();
  rmSync(unreachable.upstream, { recursive: true });
  expect(unreachable.sync().status).not.toBe(0);
  expect(() => lstatSync(link(unreachable))).toThrow();

  // A later step fails: the clone is removed, and the link it needed with it.
  const failed = brainHome();
  failed.fail("exec -- dotagents install");
  expect(failed.sync().status).not.toBe(0);
  expect(existsSync(failed.checkout)).toBe(false);
  expect(() => lstatSync(link(failed))).toThrow();

  // The next sync succeeds and makes it.
  rmSync(path.join(failed.root, "fail"));
  expect(failed.sync().status).toBe(0);
  expect(readlinkSync(link(failed))).toBe("../.agents/opencode");
});

test("the sync holds the Brain's Config repo sync lock and releases it, whether it succeeds or fails", () => {
  const brain = brainHome();
  const lock = path.join(brain.configState, "sync.lock");

  expect(brain.sync().status).toBe(0);
  expect(existsSync(lock)).toBe(false);

  brain.commit(() => brain.write("opencode/extra/file.md", "x"));
  brain.fail("exec -- dotagents install");
  expect(brain.sync().status).not.toBe(0);
  expect(existsSync(lock)).toBe(false);

  // Held by another sync, or left by a killed one: nothing is touched, and the lock stays.
  rmSync(path.join(brain.root, "fail"));
  const previous = brain.head();
  mkdirSync(lock);
  const refused = brain.sync();
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("sync.lock exists");
  expect(existsSync(lock)).toBe(true);
  expect(brain.head()).toBe(previous);
});

test("a foreign ~/.agents or a nonempty ~/.config/opencode is left alone", () => {
  const foreign = brainHome();
  mkdirSync(path.join(foreign.checkout, ".git"), { recursive: true });
  const refused = foreign.sync();
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("not syncing");
  expect(existsSync(path.join(foreign.root, "mise.log"))).toBe(false);

  const occupied = brainHome();
  mkdirSync(path.join(occupied.root, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(occupied.root, ".config", "opencode", "opencode.json"), "{}");
  const kept = occupied.sync();
  expect(kept.status).not.toBe(0);
  expect(kept.stderr).toContain("nonempty directory");
  expect(existsSync(occupied.checkout)).toBe(false);
});

test("the deploy's sync reports a failure instead of throwing", () => {
  const command =
    (output: string): Command =>
    () => {
      if (!output) throw new Error("sprite failed (exit 1); private diagnostic: /x.log");

      return output;
    };

  const revision = "a".repeat(40);
  expect(syncAgentsConfig(command(`noise\nsynced ${revision}`), selected, "u")).toBe(revision);
  expect(trySyncAgentsConfig(command(""), selected, "u")).toEqual({
    outcome: "failed",
    reason: "sprite failed (exit 1); private diagnostic: /x.log",
  });
  expect(trySyncAgentsConfig(command("done"), selected, "u")).toMatchObject({
    outcome: "failed",
    reason: "agents-config sync did not report its commit",
  });
});

test("only a credential-free GitHub HTTPS agents-config repository is accepted", () => {
  expect(agentsRepository()).toBe(defaultAgentsRepository);
  expect(agentsRepository("https://github.com/o/r")).toBe("https://github.com/o/r");

  for (const value of ["https://token@github.com/o/r.git", "git@github.com:o/r.git", "/tmp/r"])
    expect(() => agentsRepository(value)).toThrow("GitHub");
});

test("a new upstream commit is read from the default branch's head", () => {
  const head = "b".repeat(40);
  const calls: Array<readonly string[]> = [];

  const command: Command = (_program, args) => {
    calls.push(args);

    return `${head}\tHEAD`;
  };

  expect(agentsHead(command, defaultAgentsRepository)).toBe(head);
  expect(calls[0]).toEqual(["ls-remote", "--", defaultAgentsRepository, "HEAD"]);
  expect(() => agentsHead(() => "", defaultAgentsRepository)).toThrow("head commit");
});

test("the Brain loads the synced personal config and plugins, without browse", async () => {
  const brain = brainHome();
  const model = await startFakeModel();
  // The personal config picks the model here, as the User's would; the Brain's own sets none.
  brain.commit(() =>
    brain.write(
      "opencode/opencode.jsonc",
      JSON.stringify({
        ...model.config(),
        plugins: ["./plugins/session-retro"],
        instructions: ["{env:HOME}/.config/opencode/instructions/personal.md"],
        mcp: { servers: { browse: { type: "local", command: ["/nonexistent/browse", "mcp"] } } },
      }),
    ),
  );
  const synced = brain.sync();
  expect(synced.status, synced.stderr).toBe(0);
  expect(existsSync(path.join(brain.root, ".config/opencode/instructions/personal.md"))).toBe(true);
  const project = path.join(brain.root, "project");
  mkdirSync(project);

  const child = spawn(process.execPath, ["brain/dist/index.mjs"], {
    env: {
      ...process.env,
      PORT: "0",
      BRAIN_PASSWORD: "agents-config",
      BRAIN_DIRECTORY: path.join(brain.root, "srv", "brain"),
      HOME: brain.root,
      // As `start-brain.sh`: the Brain's own config root, holding the links.
      XDG_CONFIG_HOME: brain.local(configDirectory),
      XDG_DATA_HOME: path.join(brain.root, "data"),
      XDG_STATE_HOME: path.join(brain.root, "state"),
      XDG_CACHE_HOME: path.join(brain.root, "cache"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });

  try {
    let output = "";

    const url = await new Promise<string>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`Brain did not start: ${output}`)), 30000);

      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const found = /Brain listening at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];

        if (found) {
          clearTimeout(timer);
          done(found);
        }
      });
    });

    const headers = {
      Authorization: `Basic ${Buffer.from("opencode:agents-config").toString("base64")}`,
      "x-opencode-directory": project,
    };

    const list = async (resource: string) => {
      const response = await fetch(new URL(`api/${resource}`, url), {
        headers,
        signal: AbortSignal.timeout(10000),
      });

      expect(response.status).toBe(200);

      return Schema.decodeUnknownSync(Listing)(await response.json()).data;
    };

    // The Location activates its plugins on first use; wait until the personal agent appears.
    let agents: typeof Listing.Type.data = [];

    for (let attempt = 0; attempt < 40 && !agents.some((a) => a.id === "personal"); attempt++) {
      agents = await list("agent");

      if (!agents.some((a) => a.id === "personal")) await new Promise((r) => setTimeout(r, 500));
    }

    expect(agents.map((agent) => agent.id)).toContain("personal");
    expect((await list("command")).map((command) => command.name)).toContain("personal-cmd");
    expect((await list("skill")).map((skill) => skill.name ?? skill.id)).toContain(
      "personal-skill",
    );
    expect((await list("mcp")).map((server) => server.name)).not.toContain("browse");

    // Plugins activate separately from the agents: wait until every expected one is active.
    const settled = (listed: typeof Listing.Type.data) => {
      const active = (plugin: (typeof listed)[number]) => plugin.state?.status === "active";

      return (
        ["git-guardian", "session-retro"].every((id) =>
          listed.some((plugin) => plugin.id === id && active(plugin)),
        ) &&
        listed.filter((plugin) => plugin.id?.startsWith("brain.") && active(plugin)).length >= 4
      );
    };

    let plugins = await list("plugin");

    for (let attempt = 0; attempt < 40 && !settled(plugins); attempt++) {
      await new Promise((r) => setTimeout(r, 500));
      plugins = await list("plugin");
    }

    expect(
      plugins
        .filter((plugin) => plugin.source?.type === "local")
        .map((plugin) => [plugin.id, plugin.state?.status])
        .sort(([a = ""], [b = ""]) => a.localeCompare(b)),
    ).toEqual([
      ["git-guardian", "active"],
      ["session-retro", "active"],
    ]);
    expect(
      plugins
        .filter((plugin) => plugin.id?.startsWith("brain."))
        .map((plugin) => [plugin.id, plugin.state?.status])
        .sort(([a = ""], [b = ""]) => a.localeCompare(b)),
    ).toEqual([
      ["brain.config", "active"],
      ["brain.lifecycle", "active"],
      ["brain.secrets", "active"],
      ["brain.task", "active"],
      ["brain.updates", "active"],
    ]);

    // A turn shows what the model is offered: the personal plugin's direct tool is among them.
    const post = (resource: string, body: Schema.Json) =>
      fetch(new URL(`api/${resource}`, url), {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });

    const created = await post("session", { location: { directory: project } });
    expect(created.status).toBe(200);
    const session = Schema.decodeUnknownSync(Created)(await created.json()).data.id;
    expect((await post(`session/${session}/prompt`, { text: "go" })).ok).toBe(true);

    const offered = () =>
      model
        .requests()
        .flatMap((request) => request.tools ?? [])
        .flatMap((tool) => Schema.decodeUnknownOption(OfferedTool)(tool).pipe(Option.toArray))
        .map((tool) => tool.function.name);

    for (let attempt = 0; attempt < 40 && !offered().length; attempt++)
      await new Promise((r) => setTimeout(r, 500));

    expect(offered()).toContain("report_issue");
  } finally {
    await model.close();

    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
}, 60000);
