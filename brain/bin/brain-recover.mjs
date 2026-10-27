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
import { fileURLToPath } from "node:url";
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

/** Called with fixed paths by the entrypoint; exposed only for local, server-free tests. */
export function recover(paths, service) {
  const lock = path.join(paths.state, "recovery.lock");
  mkdirSync(lock); // Exclusive across overlapping requests; stale locks require operator review.

  try {
    const checkpoint = JSON.parse(
      readFileSync(path.join(paths.state, "verified-checkpoint-v1.json"), "utf8"),
    );

    if (
      !exactKeys(checkpoint, ["version", "verified", "bootId", "revisions"]) ||
      checkpoint.version !== 1 ||
      checkpoint.verified !== true ||
      !exactKeys(checkpoint.revisions, ["skills", "opencode"])
    )
      throw new Error("Invalid checkpoint");
    match(checkpoint.bootId, boot);

    const repositories = ["skills", "opencode"].flatMap((kind) =>
      target(paths[kind], checkpoint.revisions[kind]),
    );

    if (repositories.length) preflightRepositories(repositories);

    return whileStopped(service, () => {
      // Pins precede every checkout. Partial failures stay conservatively pinned on next boot.
      const pins = path.join(paths.state, "recovery-pins");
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error("Unexpected arguments");
    recover(
      {
        skills: "/home/sprite/.agents",
        opencode: "/home/sprite/.config/opencode",
        state: "/srv/brain/config-state",
      },
      {
        stop: () =>
          execFileSync("sprite-env", ["services", "stop", "brain"], {
            stdio: "ignore",
            timeout: 60000,
          }),
        restart: () =>
          execFileSync("sprite-env", ["services", "restart", "brain"], {
            stdio: "ignore",
            timeout: 60000,
          }),
      },
    );
  } catch {
    // Git, service output and checkpoint contents can contain secrets: never forward them.
    process.stderr.write(
      "Brain recovery failed; Service state may be stopped or unknown. Inspect locally before retrying; rescue refs and pins may exist.\n",
    );
    process.exitCode = 1;
  }
}
