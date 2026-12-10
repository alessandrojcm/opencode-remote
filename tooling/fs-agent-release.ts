import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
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
/** Where the latest npm web-approval link is written (gitignored Alchemy state). */
export const APPROVAL_LINK_FILE = ".alchemy/npm-approval-link";

/** How long npm may wait for the owner's web approval (possibly more than one prompt). */
const PUBLISH_TIMEOUT_MS = 10 * 60_000;

export interface PublishOptions {
  /** File that receives each npm web-approval link, unwrapped. */
  readonly approvalLinkFile?: string;
  /** Opens an approval link for the owner; defaults to the browser on a local macOS session. */
  readonly openApprovalLink?: ((link: string) => void) | undefined;
}

/**
 * The local browser, when there is one: macOS outside SSH. Over SSH the owner opens the link
 * from the link file on their own device instead.
 */
function browserOpener(): ((link: string) => void) | undefined {
  if (process.platform !== "darwin" || process.env.SSH_CONNECTION || process.env.SSH_TTY)
    return undefined;

  return (link) => {
    const opener = spawn("open", [link], { stdio: "ignore", detached: true });

    opener.once("error", () => {});
    opener.unref();
  };
}

export async function publishFsAgent(
  artifact: FsAgentArtifact,
  registry = NPM_REGISTRY,
  options: PublishOptions = {},
): Promise<string> {
  if (integrity(await readFile(artifact.tarball)) !== artifact.integrity)
    throw new Error("The fs agent tarball changed after planning; plan again");

  if (!(await checkPublished(artifact, registry))) {
    const linkFile = resolve(options.approvalLinkFile ?? APPROVAL_LINK_FILE);
    const open = "openApprovalLink" in options ? options.openApprovalLink : browserOpener();

    // A link left from an earlier run has expired; never let `cat` show it.
    rmSync(linkFile, { force: true });

    await publishTarball(artifact.tarball, registry, (link) => {
      mkdirSync(dirname(linkFile), { recursive: true, mode: 0o700 });
      writeFileSync(linkFile, `${link}\n`, { mode: 0o600 });
      open?.(link);

      return `\nnpm approval ${open ? "opened in your browser; link also" : "link"} in: cat ${relative(process.cwd(), linkFile)}\n`;
    });
  }

  await waitForPublication(artifact, registry);

  return `${artifact.name}@${artifact.version}`;
}

// oxlint-disable-next-line no-control-regex -- terminal escape sequences are the point
const TERMINAL_ESCAPES = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g;

/** A complete link: one already followed by whitespace, so a chunk boundary cannot cut it. */
const APPROVAL_LINK = /https?:\/\/\S+?\/auth\/cli\/[\w.~-]+(?=\s)/g;

/**
 * Finds npm's web-approval links in its raw output. Alchemy's renderer wraps long lines inside
 * its box, which splits the link; the raw stream never does. Returns each new link once.
 */
export function approvalLinkScanner(): (chunk: string) => string[] {
  const seen = new Set<string>();
  let tail = "";

  return (chunk) => {
    tail = (tail + chunk).replaceAll(TERMINAL_ESCAPES, "").slice(-4096);

    const found: string[] = [];

    for (const [link] of tail.matchAll(APPROVAL_LINK)) {
      if (seen.has(link)) continue;

      seen.add(link);
      found.push(link);
    }

    return found;
  };
}

/**
 * npm's web 2FA flow requires terminal stdin and stdout. Give npm its own PTY,
 * then relay that PTY's output through this process: Alchemy's interactive
 * renderer captures parent stream writes, whereas inherited file descriptors
 * write behind the renderer and hide the approval link. The renderer still wraps
 * and redraws over that output, so each link also goes to `onLink`, whose returned
 * notice is relayed after it.
 */
function publishTarball(
  tarball: string,
  registry: string,
  onLink: (link: string) => string,
): Promise<void> {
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

    const child = spawn(command, args, {
      stdio: ["inherit", "pipe", "pipe"],
      timeout: PUBLISH_TIMEOUT_MS,
    });

    const scan = approvalLinkScanner();

    const relay = (target: NodeJS.WriteStream) => (chunk: Buffer) => {
      target.write(chunk);

      for (const link of scan(chunk.toString("utf8"))) target.write(onLink(link));
    };

    child.stdout.on("data", relay(process.stdout));
    child.stderr.on("data", relay(process.stderr));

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

/**
 * `FS_AGENT_PUBLISH_WAIT_MINUTES` lets a CI deploy wait for a publication running alongside it
 * (the release workflow on the same merge) instead of racing it. Only "not published yet" is
 * waited for; different published bytes or a registry error still fail at once.
 */
export function publicationWait(
  environment: NodeJS.ProcessEnv,
): Required<PublicationWaitOptions> | undefined {
  const raw = environment.FS_AGENT_PUBLISH_WAIT_MINUTES;

  if (raw === undefined || raw === "") return undefined;

  const minutes = Number(raw);

  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120)
    throw new Error("FS_AGENT_PUBLISH_WAIT_MINUTES must be a whole number of minutes, 1 to 120");

  return { attempts: minutes * 2, intervalMs: 30_000 };
}

if (import.meta.main) {
  const artifact = await packFsAgent(process.cwd());
  const wait = publicationWait(process.env);

  if (wait) await waitForPublication(artifact, NPM_REGISTRY, wait);
  else if (!(await checkPublished(artifact)))
    throw new Error(`${artifact.name}@${artifact.version} is not published; release it first`);

  console.log(`Published fs agent matches the workspace: ${artifact.name}@${artifact.version}`);
}
