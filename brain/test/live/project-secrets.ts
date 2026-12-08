import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { ConfigRepoLock } from "../../src/config-repos/config-repos.ts";
import { FnoxAge } from "../../src/config-repos/fnox-age.ts";
import { ProjectSecrets } from "../../src/config-repos/project-secrets.ts";
import { agentFileBackend } from "../../src/files/agent.ts";
import { pinnedFsAgent, SandboxFsAgent } from "../../src/files/sandbox-fs-agent.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { BrainSpawner, RoutedSpawner, SandboxSpawners } from "../../src/routing/spawner.ts";
import { BrainProcess, SandboxTransports, shq } from "../../src/routing/transport.ts";

/** Opt-in: real independent Sandbox disks; this does not exercise the Worker or UI. */
const names = [process.env.BRAIN_LIVE_SECRETS_A, process.env.BRAIN_LIVE_SECRETS_B];
const sshConfig = process.env.BRAIN_LIVE_SECRETS_SSH_CONFIG;

if (!names[0] || !names[1] || !sshConfig)
  throw new Error(
    "BRAIN_LIVE_SECRETS_A, BRAIN_LIVE_SECRETS_B and BRAIN_LIVE_SECRETS_SSH_CONFIG are required",
  );

if (
  names[0] === names[1] ||
  names.some((name) => !name || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name))
)
  throw new Error("Two distinct SSH host aliases are required");

if (!path.isAbsolute(sshConfig)) throw new Error("BRAIN_LIVE_SECRETS_SSH_CONFIG must be absolute");

const hosts = [names[0], names[1]] as const;

const required = (items: readonly string[], index: number) => {
  const value = items[index];

  if (!value) throw new Error("Live fixture was not initialized");

  return value;
};

const run = promisify(execFile);
const owner = `secrets36-${randomUUID()}`;
const pidDirectory = `/tmp/${owner}`;
const sshOptions = ["-F", sshConfig, "-o", "BatchMode=yes", "-o", "ControlMaster=no"];
const local = mkdtempSync(path.join(os.tmpdir(), "project-secrets-live-"));
const roots: string[] = [];
const projects: string[] = [];
let runtime: ManagedRuntime.ManagedRuntime<ProjectSecrets, never> | undefined;

/** Independent inspection path; stderr and argv contain no Secret values or credentials. */
const ssh = async (host: string, line: string) =>
  (
    await run("ssh", ["-T", ...sshOptions, host, line], {
      encoding: "buffer",
      maxBuffer: 32 * 1024 * 1024,
    })
  ).stdout;

const text = async (host: string, line: string) => (await ssh(host, line)).toString("utf8").trim();

describe("live Project Secrets across two independent Sandboxes", () => {
  const values = [`secrets36-a-${randomUUID()}`, `secrets36-b-${randomUUID()}`] as const;
  const privateKeys = [path.join(local, "brain-key"), path.join(local, "user-key")] as const;
  const sentinel = path.join(local, "config", "opencode", "fnox.toml");
  const sentinelContent = "legacy global ciphertext sentinel; never modified\n";

  beforeAll(async () => {
    for (const key of privateKeys)
      execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    const recipients = privateKeys.map((key) => readFileSync(`${key}.pub`, "utf8").trim());
    const config = `[providers.age]\ntype = "age"\nrecipients = ${JSON.stringify(recipients)}\n`;
    const configBase64 = Buffer.from(config).toString("base64");
    mkdirSync(path.dirname(sentinel), { recursive: true });
    writeFileSync(sentinel, sentinelContent);

    for (const host of hosts) {
      const root = await text(
        host,
        `umask 077; d=$(mktemp -d "$HOME/${owner}-XXXXXX") && realpath "$d"`,
      );

      if (!root.startsWith("/home/sprite/") || !path.posix.basename(root).startsWith(`${owner}-`))
        throw new Error("Sandbox returned an unexpected temporary directory");
      roots.push(root);
      const project = `${root}/project`;
      projects.push(project);
      expect(existsSync(project)).toBe(false);

      const setup = [
        'export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"',
        `git init --bare --initial-branch=main ${shq(`${root}/upstream.git`)} >/dev/null`,
        `git clone ${shq(`${root}/upstream.git`)} ${shq(project)} >/dev/null 2>&1`,
        `git -C ${shq(project)} config user.name 'Live test'`,
        `git -C ${shq(project)} config user.email 'live-test@example.invalid'`,
        `printf %s ${shq(configBase64)} | base64 -d > ${shq(`${project}/fnox.toml`)}`,
        `git -C ${shq(project)} add fnox.toml`,
        `git -C ${shq(project)} commit -m initial >/dev/null`,
        `git -C ${shq(project)} push -u origin main >/dev/null 2>&1`,
        'test -z "${SPRITE_TOKEN:-}"',
      ].join(" && ");

      await ssh(host, setup);
    }

    const router = SandboxRouter.layer({
      routes: projects.map((prefix, index) => ({ prefix, sandbox: required(hosts, index) })),
      dataDirectory: path.join(local, "brain-data"),
    }).pipe(Layer.provide(ProjectRouteStore.layerMemory()), Layer.orDie);

    const transports = SandboxTransports.layer(() => ({ options: sshOptions })).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          BrainSpawner.layer,
          BrainProcess.layerTest({ bootId: owner, env: process.env, pidDirectory }),
          NodeFileSystem.layer,
        ),
      ),
    );

    const services = ProjectSecrets.layer.pipe(
      Layer.provideMerge(RoutedSpawner.layer),
      Layer.provideMerge(SandboxSpawners.layer),
      Layer.provideMerge(
        agentFileBackend.pipe(
          Layer.provide(SandboxFsAgent.layer(pinnedFsAgent)),
          Layer.provideMerge(transports),
        ),
      ),
      Layer.provideMerge(router),
      Layer.provideMerge(ConfigRepoLock.layer),
      Layer.provideMerge(FnoxAge.layer("fnox").pipe(Layer.provide(NodeServices.layer))),
    );

    runtime = ManagedRuntime.make(services);
  }, 180000);

  afterAll(async () => {
    const disposed = await Promise.allSettled(runtime ? [runtime.dispose()] : []);

    const results = await Promise.allSettled(
      hosts.map(async (host, index) => {
        const root = roots[index];

        if (root) await ssh(host, `rm -rf -- ${shq(root)} ${shq(pidDirectory)}`);
      }),
    );

    rmSync(local, { recursive: true, force: true });
    const failure = [...disposed, ...results].find((result) => result.status === "rejected");

    if (failure?.status === "rejected") throw failure.reason;
  }, 180000);

  test("encrypts, pushes, independently decrypts and removes without copying working copies to the Brain", async () => {
    if (!runtime) throw new Error("Live runtime was not initialized");
    const active = runtime;

    for (const [index, project] of projects.entries()) {
      await active.runPromise(
        Effect.flatMap(ProjectSecrets, (service) =>
          service.set(project, "SAME_NAME", Redacted.make(required(values, index))),
        ),
      );
      expect(
        await active.runPromise(
          Effect.flatMap(ProjectSecrets, (service) => service.names(project)),
        ),
      ).toEqual(["SAME_NAME"]);
      expect(existsSync(project)).toBe(false);
    }

    const ciphertexts: string[] = [];

    for (const [index, host] of hosts.entries()) {
      const project = required(projects, index);
      const root = required(roots, index);
      const encrypted = await text(host, `cat ${shq(`${project}/fnox.toml`)}`);
      ciphertexts.push(encrypted);
      expect(encrypted.includes(values[0]) || encrypted.includes(values[1])).toBe(false);

      const revisions = await text(
        host,
        `git -C ${shq(project)} rev-parse HEAD; git --git-dir=${shq(`${root}/upstream.git`)} rev-parse refs/heads/main`,
      );

      const [head, upstream] = revisions.split("\n");
      expect(head).toMatch(/^[a-f0-9]{40,64}$/);
      expect(head).toBe(upstream);
      const checkConfig = path.join(local, `verify-${index}.toml`);
      writeFileSync(checkConfig, encrypted);

      const decrypted = execFileSync(
        "fnox",
        ["--no-daemon", "--non-interactive", "-c", checkConfig, "get", "SAME_NAME"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            HOME: local,
            FNOX_CONFIG_DIR: local,
            FNOX_AGE_KEY_FILE: privateKeys[1],
          },
        },
      );

      expect(decrypted === `${values[index]}\n`).toBe(true);
      const archive = await ssh(host, `tar -cf - -C ${shq(root)} project upstream.git`);

      const gitObjects = await ssh(
        host,
        `git -C ${shq(project)} cat-file --batch-all-objects --batch`,
      );

      for (const content of [archive, gitObjects]) {
        for (const value of values) expect(content.includes(Buffer.from(value))).toBe(false);

        for (const key of privateKeys) expect(content.includes(readFileSync(key))).toBe(false);
      }

      expect(await text(host, 'test -z "${SPRITE_TOKEN:-}" && printf absent')).toBe("absent");
    }

    expect(ciphertexts[0] === ciphertexts[1]).toBe(false);
    const projectA = required(projects, 0);
    const projectB = required(projects, 1);
    await active.runPromise(
      Effect.flatMap(ProjectSecrets, (service) => service.remove(projectA, "SAME_NAME")),
    );
    expect(
      await active.runPromise(Effect.flatMap(ProjectSecrets, (service) => service.names(projectA))),
    ).toEqual([]);
    expect(
      await active.runPromise(Effect.flatMap(ProjectSecrets, (service) => service.names(projectB))),
    ).toEqual(["SAME_NAME"]);
    expect(await text(hosts[1], `cat ${shq(`${projectB}/fnox.toml`)}`)).toBe(ciphertexts[1]);
    expect(readFileSync(sentinel, "utf8")).toBe(sentinelContent);

    for (const project of projects) expect(existsSync(project)).toBe(false);
  }, 180000);
});
