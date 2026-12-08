#!/usr/bin/env node
// Independent of OpenCode and its HTTP server. Paths and service identity are product-owned.
import { execFileSync } from "node:child_process";
import { match } from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { preflightRepositories, restoreRepositories } from "./recovery-git.mjs";

const sha = /^[a-f0-9]{40,64}$/;
const boot = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

const exactKeys = (value, keys) =>
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value)
    .sort((a, b) => a.localeCompare(b))
    .join(",") === [...keys].sort((a, b) => a.localeCompare(b)).join(",");

const target = (directory, revision) => {
  if (revision === null) {
    if (existsSync(directory) && readdirSync(directory).length !== 0)
      throw new Error("Absent checkpoint target is no longer empty");

    return [];
  }

  match(revision, sha);

  return [{ directory, revision }];
};

const restartAfterFailure = (service, primary) => {
  try {
    service.restart();
  } catch (restartError) {
    // Preserve both failures internally; the executable projects only a fixed safe message.
    throw new AggregateError([primary, restartError], String(primary), { cause: primary });
  }
};

const whileStopped = (service, action) => {
  let result;

  try {
    service.stop();
    result = action();
  } catch (error) {
    restartAfterFailure(service, error);
    throw error;
  }

  service.restart();

  return result;
};

/** Whether `child` is `parent` or lies beneath it; both are absolute and normalized. */
const within = (parent, child) => {
  const relative = path.relative(parent, child);

  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
  );
};

/** The verified roots must be absolute, normalized paths outside the state directory. */
const root = (state, directory) => {
  match(directory, /^\/[^\0]*$/);

  if (path.resolve(directory) !== directory || within(state, directory))
    throw new Error("Invalid checkpoint roots");

  return directory;
};

/**
 * Restores the one published recovery target in `state`: the User-verified revisions and the
 * Config roots they were verified at, written together by one rename. Exported for local tests.
 */
export function recover(state, service) {
  const lock = path.join(state, "recovery.lock");
  // Exclusive across overlapping requests, and a Brain that starts meanwhile (supervisor backoff
  // or an HTTP wake) waits for it before touching Git. Stale locks require operator review.
  mkdirSync(lock);

  try {
    const checkpoint = JSON.parse(
      readFileSync(path.join(state, "verified-checkpoint-v2.json"), "utf8"),
    );

    if (
      !exactKeys(checkpoint, ["version", "verified", "bootId", "revisions", "roots"]) ||
      checkpoint.version !== 2 ||
      checkpoint.verified !== true ||
      !exactKeys(checkpoint.revisions, ["skills", "opencode"]) ||
      !exactKeys(checkpoint.roots, ["skills", "opencode"])
    )
      throw new Error("Invalid checkpoint");
    match(checkpoint.bootId, boot);

    const paths = {
      skills: root(state, checkpoint.roots.skills),
      opencode: root(state, checkpoint.roots.opencode),
    };

    // Disjoint repos: identical roots, or one root inside the other (either way), would make
    // restoring one repo rewrite part of the other.
    if (within(paths.skills, paths.opencode) || within(paths.opencode, paths.skills))
      throw new Error("Invalid checkpoint roots");

    const repositories = ["skills", "opencode"].flatMap((kind) =>
      target(paths[kind], checkpoint.revisions[kind]),
    );

    if (repositories.length) preflightRepositories(repositories);

    return whileStopped(service, () => {
      // Pins precede every checkout. Partial failures stay conservatively pinned on next boot.
      const pins = path.join(state, "recovery-pins");
      mkdirSync(pins, { recursive: true });

      for (const kind of ["skills", "opencode"]) {
        const temp = path.join(pins, `.${kind}-${randomUUID()}.tmp`);
        writeFileSync(
          temp,
          JSON.stringify({ version: 1, revision: checkpoint.revisions[kind] }) + "\n",
          { mode: 0o600, flag: "wx" },
        );
        renameSync(temp, path.join(pins, `${kind}.json`));
      }

      return repositories.length ? restoreRepositories(repositories) : [];
    });
  } finally {
    rmSync(lock, { recursive: true });
  }
}

// `import.meta.main` also holds when Node reaches this file through a symlinked release.
if (import.meta.main) {
  try {
    if (process.argv.length !== 2) throw new Error("Unexpected arguments");
    // Same default as the Brain's BRAIN_DIRECTORY. Sprites exec supplies no environment.
    const state = path.join(process.env.BRAIN_DIRECTORY || "/srv/brain", "config-state");

    const service = (...args) =>
      execFileSync("sprite-env", ["services", ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 60000,
      });

    recover(state, {
      stop: () => {
        try {
          service("stop", "brain");
        } catch (error) {
          // `stop` refuses a Service that is not running, such as a crashed Brain that exhausted
          // its restarts. Only a confirmed stopped or failed state counts as stopped.
          // A Brain the runtime starts meanwhile waits for the recovery lock before any Git access.
          const { state: current } = JSON.parse(service("get", "brain"));

          if (current?.status !== "failed" && current?.status !== "stopped") throw error;
        }
      },
      restart: () => service("restart", "brain"),
    });
  } catch {
    // Git, service output and checkpoint contents can contain secrets: never forward them.
    process.stderr.write(
      "Brain recovery failed; Service state may be stopped or unknown. Inspect locally before retrying; rescue refs and pins may exist.\n",
    );
    process.exitCode = 1;
  }
}
