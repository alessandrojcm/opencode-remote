import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Schema } from "effect";

const exec = promisify(execFile);
export const NPM_REGISTRY = "https://registry.npmjs.org";
export const FS_AGENT_NAME = "@alessandrojcm/remote-opencode-fs-agent";

const Manifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  bin: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const BrainManifest = Schema.Struct({ dependencies: Schema.Record(Schema.String, Schema.String) });

const PackResult = Schema.Array(
  Schema.Struct({
    filename: Schema.String,
    integrity: Schema.String,
    files: Schema.Array(Schema.Struct({ path: Schema.String, mode: Schema.Number })),
  }),
);

const Published = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  dist: Schema.Struct({ integrity: Schema.String }),
});

export interface FsAgentArtifact {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly tarball: string;
}

export interface PublicationWaitOptions {
  readonly attempts?: number;
  readonly intervalMs?: number;
}

const publicationWaitDefaults = { attempts: 60, intervalMs: 5_000 } as const;

function integrity(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** Pack once; the Action's input includes the bytes' digest, not just an npm version. */
export async function packFsAgent(root: string): Promise<FsAgentArtifact> {
  const manifest = Schema.decodeUnknownSync(Manifest)(
    JSON.parse(await readFile(resolve(root, "fs-agent/package.json"), "utf8")),
  );

  if (manifest.name !== FS_AGENT_NAME || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(manifest.version))
    throw new Error("The fs agent needs its canonical public npm name and an exact version");

  const brain = Schema.decodeUnknownSync(BrainManifest)(
    JSON.parse(await readFile(resolve(root, "brain/package.json"), "utf8")),
  );

  if (brain.dependencies[manifest.name] !== `workspace:${manifest.version}`)
    throw new Error("Brain fs agent pin must exactly match the workspace package version");

  const destination = resolve(root, ".alchemy/fs-agent");
  await mkdir(destination, { recursive: true });

  const result = await exec(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", destination],
    { cwd: resolve(root, "fs-agent") },
  );

  const packs = Schema.decodeUnknownSync(PackResult)(JSON.parse(result.stdout));
  const pack = packs[0];

  if (packs.length !== 1 || !pack || pack.filename !== pack.filename.split("/").at(-1))
    throw new Error("npm pack did not return exactly one tarball filename");

  // Tar modes are part of the integrity; a CI artifact round-trip once dropped the bin's +x.
  for (const target of Object.values(manifest.bin ?? {})) {
    const path = target.replace(/^\.\//, "");
    const file = pack.files.find((entry) => entry.path === path);

    if (!file || (file.mode & 0o111) === 0)
      throw new Error(`fs agent bin ${path} is not executable in the packed tarball`);
  }

  const tarball = resolve(destination, pack.filename);
  const actual = integrity(await readFile(tarball));

  if (actual !== pack.integrity) throw new Error("npm pack integrity does not match its tarball");

  return { name: manifest.name, version: manifest.version, tarball, integrity: actual };
}

/** Only a 404 means unpublished; auth, registry and network failures must stop a release. */
export async function checkPublished(
  artifact: FsAgentArtifact,
  registry = NPM_REGISTRY,
): Promise<boolean> {
  const response = await fetch(
    `${registry}/${encodeURIComponent(artifact.name)}/${encodeURIComponent(artifact.version)}`,
    { cache: "no-store", signal: AbortSignal.timeout(30_000) },
  );

  if (response.status === 404) return false;

  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}`);

  const published = Schema.decodeUnknownSync(Published)(await response.json());

  if (
    published.name !== artifact.name ||
    published.version !== artifact.version ||
    published.dist.integrity !== artifact.integrity
  )
    throw new Error(
      `${artifact.name}@${artifact.version} is published with different bytes; bump the fs agent version`,
    );

  return true;
}

/** npm may process a successful publication before its version endpoint is visible. */
export async function waitForPublication(
  artifact: FsAgentArtifact,
  registry = NPM_REGISTRY,
  options: PublicationWaitOptions = {},
): Promise<true> {
  const attempts = options.attempts ?? publicationWaitDefaults.attempts;
  const intervalMs = options.intervalMs ?? publicationWaitDefaults.intervalMs;

  if (!Number.isInteger(attempts) || attempts < 1)
    throw new Error("Publication visibility attempts must be a positive integer");

  if (!Number.isFinite(intervalMs) || intervalMs < 0)
    throw new Error(
      "Publication visibility interval must be a non-negative number of milliseconds",
    );

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (await checkPublished(artifact, registry)) return true;

    if (attempt < attempts) await sleep(intervalMs);
  }

  throw new Error(
    `${artifact.name}@${artifact.version} was not visible after ${attempts} checks; npm may still be processing the publication`,
  );
}

/** Retry-safe across lost Alchemy state: an identical published version is already complete. */
export async function publishFsAgent(
  artifact: FsAgentArtifact,
  registry = NPM_REGISTRY,
): Promise<string> {
  if (integrity(await readFile(artifact.tarball)) !== artifact.integrity)
    throw new Error("The fs agent tarball changed after planning; plan again");

  if (!(await checkPublished(artifact, registry))) await publishTarball(artifact.tarball, registry);

  await waitForPublication(artifact, registry);

  return `${artifact.name}@${artifact.version}`;
}

/**
 * npm's web 2FA flow requires terminal stdin and stdout. Give npm its own PTY,
 * then relay that PTY's output through this process: Alchemy's interactive
 * renderer captures parent stream writes, whereas inherited file descriptors
 * write behind the renderer and hide the approval link.
 */
function publishTarball(tarball: string, registry: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const npmArgs = [
      "publish",
      tarball,
      "--ignore-scripts",
      "--access",
      "public",
      "--registry",
      registry,
    ];

    const [command, args] =
      process.platform === "darwin"
        ? (["script", ["-q", "/dev/null", "npm", ...npmArgs]] as const)
        : ([
            "script",
            [
              "-q",
              "-e",
              "-c",
              ["npm", ...npmArgs]
                .map((argument) => `'${argument.replaceAll("'", "'\"'\"'")}'`)
                .join(" "),
              "/dev/null",
            ],
          ] as const);

    const child = spawn(command, args, { stdio: ["inherit", "pipe", "pipe"], timeout: 120_000 });

    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);

    child.once("error", (error) =>
      reject(new Error(`Could not start npm publish: ${error.message}`)),
    );
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            signal
              ? `npm publish was terminated by ${signal}`
              : `npm publish failed with exit code ${code ?? "unknown"}`,
          ),
        );
    });
  });
}

if (import.meta.main) {
  const artifact = await packFsAgent(process.cwd());

  if (!(await checkPublished(artifact)))
    throw new Error(`${artifact.name}@${artifact.version} is not published; release it first`);

  console.log(`Published fs agent matches the workspace: ${artifact.name}@${artifact.version}`);
}
