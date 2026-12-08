/**
 * Regenerates `src/generated/` from the vendored Sprites beta spec, after patching the gaps the
 * published spec has (see README "Generated API client").
 *
 *   pnpm --filter @remote-opencode/sprites generate:api            # from the vendored spec
 *   pnpm --filter @remote-opencode/sprites generate:api --refresh  # re-download it first
 *
 * Needs TypeScript 6: @hey-api/openapi-ts 0.99.0 crashes on TypeScript 7.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@hey-api/openapi-ts";
import { SPRITES_API_VERSION } from "../src/api-version.ts";

const specUrl = `https://api.sprites.dev/openapi.json?version=beta-${SPRITES_API_VERSION}`;

const specPath = fileURLToPath(
  new URL(`../openapi/sprites-beta-${SPRITES_API_VERSION}.json`, import.meta.url),
);

const output = fileURLToPath(new URL("../src/generated", import.meta.url));

/** The parts of the OpenAPI document the patch touches; the rest passes through untouched. */
interface Spec {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

interface Operation {
  operationId: string;
  parameters?: Parameter[];
  requestBody?: { content: Record<string, { schema: Schema }>; required?: boolean };
}

interface Parameter {
  in: string;
  name: string;
  required: boolean;
  schema: Schema;
}

interface Schema {
  $ref?: string;
  type?: string | string[];
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: string[];
}

if (process.argv.includes("--refresh")) {
  const response = await fetch(specUrl);

  if (!response.ok) throw new Error(`Spec download failed: HTTP ${response.status}`);

  await writeFile(specPath, `${JSON.stringify(await response.json(), null, 2)}\n`);
}

// SAFETY: the vendored file is the Sprites OpenAPI 3.1 document; the generator validates it.
const spec = JSON.parse(await readFile(specPath, "utf8")) as Spec;

const clusterParameter: Parameter = {
  in: "path",
  name: "cluster",
  required: true,
  schema: { type: "string" },
};

/** A copy of an org-scoped service-grant operation under `/v1/clusters/{cluster}`. */
function clusterOperation(path: string, method: string, operationId: string): Operation {
  const operation = structuredClone(spec.paths[path]![method]!);

  operation.operationId = operationId;
  operation.parameters = [clusterParameter, ...(operation.parameters ?? [])];

  if (operation.requestBody)
    operation.requestBody.content = {
      "application/json": { schema: { $ref: "#/components/schemas/ClusterServiceGrantRequest" } },
    };

  return operation;
}

function patch() {
  const schemas = spec.components.schemas;
  const grantRequest = schemas.ServiceGrantRequest!;

  // Gap: cluster-scoped grants exist (verified live, ticket 65) but are not in the spec. They take
  // `source_ref` (a Sprite name) and `target_ref` (`<sprite>/<service>`) and answer with `scope:
  // "cluster"` and `cluster_id`.
  schemas.ClusterServiceGrantRequest = {
    ...structuredClone(grantRequest),
    description: "A grant from one Sprite to one service on another, within one cluster.",
    properties: {
      ...structuredClone(grantRequest.properties),
      source_ref: { type: "string", description: "Source Sprite name." },
      target_ref: { type: "string", description: "Target `<sprite>/<service>`." },
    },
    required: ["id", "service_name", "source_ref", "target_ref"],
  };
  schemas.ServiceGrantScope!.enum = ["org", "cluster"];

  for (const name of ["ServiceGrant", "ServiceGrantEvent", "ServiceGrantDeletedEvent"])
    schemas[name]!.properties!.cluster_id = { type: ["string", "null"] };

  const list = "/v1/service-grants";
  const one = "/v1/service-grants/{service_name}/{id}";

  spec.paths["/v1/clusters/{cluster}/service-grants"] = {
    get: clusterOperation(list, "get", "list_cluster_service_grants"),
    post: clusterOperation(list, "post", "create_cluster_service_grant"),
  };
  spec.paths["/v1/clusters/{cluster}/service-grants/{service_name}/{id}"] = {
    get: clusterOperation(one, "get", "get_cluster_service_grant"),
    patch: clusterOperation(one, "patch", "patch_cluster_service_grant"),
    delete: clusterOperation(one, "delete", "delete_cluster_service_grant"),
  };
}

patch();

const patched = resolve(await mkdtemp(resolve(tmpdir(), "sprites-openapi-")), "openapi.json");

await writeFile(patched, JSON.stringify(spec));

await rm(output, { recursive: true, force: true });

await createClient({
  input: patched,
  output: { path: output, importFileExtension: ".ts" },
  plugins: ["@hey-api/client-fetch", "@hey-api/typescript", "@hey-api/sdk"],
  logs: { level: "warn" },
});

await rm(dirname(patched), { recursive: true });
