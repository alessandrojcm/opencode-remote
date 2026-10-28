import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Project only fixed outcomes; npm debug logs can contain URLs and credentials. */
export function npmPublishDiagnostics(log: string, env: NodeJS.ProcessEnv) {
  const statuses: number[] = [];

  for (const line of log.split("\n")) {
    const exchange = line.match(
      /\bhttp fetch POST (\d{3}) https:\/\/registry\.npmjs\.org\/-\/npm\/v1\/oidc\/token\/exchange\/package\//,
    );

    if (exchange) statuses.push(Number(exchange[1]));
  }

  return {
    githubActions: env.GITHUB_ACTIONS === "true",
    githubRequestUrlPresent: Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL),
    githubRequestTokenPresent: Boolean(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN),
    npmIdTokenPresent: Boolean(env.NPM_ID_TOKEN),
    exchangeHttpStatuses: statuses,
    missingPermissions: log.includes(
      "oidc Skipped because incorrect permissions for id-token within GitHub workflow",
    ),
    githubTokenFetchFailed: log.includes("oidc Failed to fetch id_token from GitHub:"),
    exchangeFailed: log.includes("oidc Failed token exchange request with body message:"),
    tokenAccepted: log.includes("oidc Successfully retrieved and set token"),
    otherOidcFailure: log.includes("oidc Failure with message:"),
  };
}

if (import.meta.main) {
  const { stdout: version } = await exec("npm", ["--version"]);
  const { stdout: cache } = await exec("npm", ["config", "get", "cache"]);
  const directory = join(cache.trim(), "_logs");

  const names = (await readdir(directory))
    .filter((name) => name.endsWith(".log"))
    .sort()
    .reverse();

  let publicationLog: string | undefined;

  for (const name of names) {
    const log = await readFile(join(directory, name), "utf8");

    if (!/\bverbose title npm publish\b/.test(log)) continue;
    publicationLog = log;
    break;
  }

  console.log(
    JSON.stringify({
      npmVersion: version.trim(),
      publicationLogFound: publicationLog !== undefined,
      ...npmPublishDiagnostics(publicationLog ?? "", process.env),
    }),
  );
}
