import type { SpriteInfo } from "../src/index.ts";

/** A Sprite as the API answers it: every field the spec requires, around `info`. */
export function spriteResponse(info: SpriteInfo) {
  return {
    id: info.id ?? `api-${info.name}`,
    name: info.name,
    status: info.status ?? "cold",
    labels: [...info.labels],
    url: info.url ?? null,
    created_at: "2026-12-08T00:00:00Z",
    updated_at: "2026-12-08T00:00:00Z",
    environment_version: null,
    last_running_at: null,
    last_warming_at: null,
    organization: "fixture",
    ref: `default/${info.name}`,
    secret_env_names: [],
    services: {},
    url_settings: { auth: "sprite", private_access: "admins" },
    version: null,
  };
}

/** A one-page Sprite list as the API answers it. */
export function spriteList(sprites: readonly SpriteInfo[]) {
  const data = sprites.map(spriteResponse);

  return {
    sprites: data,
    data,
    has_more: false,
    next_continuation_token: null,
    name: null,
    org: { name: "fixture", running_limit: null, warm_limit: null },
    pagination: { next_page_token: null, page_size: 50 },
    cold: 0,
    warm: 0,
    running: 0,
    suspended: 0,
    running_limit: null,
    warm_limit: null,
  };
}

/** A lease the fake answers with; `until` is null when none is held. */
function lease(until: number | null) {
  return {
    auto_idle: true,
    idle_timeout_ms: 30_000,
    keep_awake_until_ms: until,
    max_keep_awake_ms: 3_600_000,
  };
}

interface Grant {
  id: string;
  service_name: string;
  scope: "org" | "cluster";
  cluster_id: string | null;
  source: { labels_all: string[] };
  target: { labels_all: string[] };
  source_ref?: string;
  target_ref?: string;
  description: string | null;
}

interface Service {
  endpoint: { port: number; protocol: string } | null;
  process: { argv: string[] } | { shell: string } | null;
}

const ndjson = (...events: readonly object[]) =>
  new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(""), {
    headers: { "Content-Type": "application/x-ndjson" },
  });

/** Failures after a stream starts: HTTP 200 with a final error event. */
const streamError = (code: string) =>
  ndjson(
    { type: "info", data: "working" },
    { type: "error", error: { code, message: "fixture detail", details: {}, request_id: null } },
  );

const jsonError = (status: number, code: string) =>
  Response.json(
    { error: { code, message: "fixture detail", details: {}, request_id: null } },
    { status },
  );

/**
 * An offline Sprites API behind `fetch`: the generated client's REST calls, answered with bodies
 * its Schemas accept, and Sprites 2's NDJSON mutations (HTTP 200 even on failure).
 */
export function fakeSpritesApi(seed: Iterable<SpriteInfo> = []) {
  const sprites = new Map<string, { -readonly [K in keyof SpriteInfo]: SpriteInfo[K] }>(
    [...seed].map((info) => [info.name, { ...info }]),
  );

  const leases = new Map<string, number>();
  const services = new Map<string, Service>();
  const checkpoints = new Set<string>();
  const grants: Grant[] = [];
  /** Live minted children and their creation limits. */
  const tokens = new Map<string, number | undefined>();
  const requests: Request[] = [];
  let created = 0;

  // SAFETY: the fake only receives bodies the clients under test serialise as JSON objects.
  const body = async <T>(request: Request) => (await request.json()) as T;

  const route = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent);
    const [root, name, action, service] = parts;

    if (root === "tokens") {
      if (name === "self") {
        const bearer = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
        const limit = tokens.get(bearer);

        return Response.json({
          id: tokens.has(bearer) ? "fixture-child-id" : "fixture-root",
          format: "macaroon",
          max_child_ttl: tokens.has(bearer) ? 0 : 31_536_000,
          sprites_created: created,
          expires_at: null,
          caveats: [
            { type: "SpritesOrganization", body: { id: 1 } },
            ...(limit === undefined
              ? []
              : [{ type: "CreateLimits", body: { limits: { max_sprites: limit } } }]),
          ],
        });
      }

      if (name === "revoke") {
        const { token } = await body<{ token: string }>(request);

        if (!tokens.delete(token)) return jsonError(400, "invalid_token");

        return new Response(null, { status: 204 });
      }

      const mint = await body<{ ttl?: number; max_sprites?: number }>(request);

      if (!mint.ttl) return jsonError(400, "ttl_required");

      const token = `fixture-child-${tokens.size + 1}`;
      tokens.set(token, mint.max_sprites);

      return Response.json(
        { id: `token-id-${tokens.size}`, token, description: null, expires_at: null },
        { status: 201 },
      );
    }

    if (root === "service-grants" || root === "clusters") {
      const cluster = root === "clusters" ? name! : null;
      const [service, id] = root === "clusters" ? [parts[3], parts[4]] : [name, action];
      const scoped = grants.filter((grant) => grant.cluster_id === cluster);

      // One grant per page, so a client that ignores `next_page_token` sees only the first.
      if (request.method === "GET") {
        const at = Number(url.searchParams.get("page_token") ?? "0");

        return Response.json({
          data: scoped.slice(at, at + 1),
          pagination: {
            next_page_token: at + 1 < scoped.length ? String(at + 1) : null,
            page_size: 1,
          },
        });
      }

      if (request.method === "DELETE") {
        const index = grants.findIndex(
          (grant) =>
            grant.cluster_id === cluster && grant.id === id && grant.service_name === service,
        );

        if (index < 0) return streamError("not_found");

        const [deleted] = grants.splice(index, 1);

        return ndjson({ ...deleted, type: "service_grant_deleted" });
      }

      const grant = await body<Omit<Grant, "scope" | "cluster_id">>(request);

      if (cluster) {
        const [target, targetService] = (grant.target_ref ?? "").split("/");

        if (
          !sprites.has(grant.source_ref ?? "") ||
          !services.has(`${target}/${targetService}`) ||
          targetService !== grant.service_name
        )
          return streamError("invalid_service_ref");

        grant.source = { labels_all: [`sprite.sprite:${grant.source_ref}`] };
        grant.target = { labels_all: [`sprite.sprite:${target}`] };
      }

      const stored: Grant = {
        ...grant,
        description: grant.description ?? null,
        scope: cluster ? "cluster" : "org",
        cluster_id: cluster,
      };

      grants.push(stored);

      return ndjson({ ...stored, type: "service_grant" });
    }

    if (root !== "sprites") return new Response("not found", { status: 404 });

    if (!name && request.method === "GET") {
      const prefix = url.searchParams.get("prefix") ?? "";

      return Response.json(
        spriteList([...sprites.values()].filter((info) => info.name.startsWith(prefix))),
      );
    }

    if (!name && request.method === "POST") {
      const sprite = await body<{ name: string; labels: string[] }>(request);

      if (sprites.has(sprite.name)) return jsonError(409, "already_exists");

      const info = {
        id: `api-${sprite.name}`,
        name: sprite.name,
        status: "cold",
        labels: sprite.labels,
      };

      sprites.set(sprite.name, info);
      created++;

      return Response.json(spriteResponse(info), { status: 201 });
    }

    const info = sprites.get(name ?? "");

    if (!info) return action ? streamError("not_found") : jsonError(404, "not_found");

    if (!action) {
      if (request.method === "DELETE") {
        sprites.delete(info.name);

        return new Response(null, { status: 204 });
      }

      if (request.method === "PUT") {
        // Like the live API, which rejects the spec's add_labels/remove_labels.
        const change = await body<{ labels?: string[] }>(request);

        if (!change.labels)
          return Response.json(
            { error: "request must include url_settings or labels" },
            { status: 400 },
          );

        info.labels = change.labels;

        return Response.json(spriteResponse(info));
      }

      return Response.json(spriteResponse(info));
    }

    switch (action) {
      case "start":
      case "stop":
        info.status = action === "start" ? "running" : "warm";

        return ndjson({ type: "status", status: info.status });
      case "keep-awake": {
        if (request.method === "POST") {
          const { duration_ms } = await body<{ duration_ms: number }>(request);

          if (duration_ms > 3_600_000) return jsonError(400, "invalid_keep_awake_duration");

          leases.set(info.name, Date.now() + duration_ms);
        }

        if (request.method === "DELETE") leases.delete(info.name);

        return Response.json(lease(leases.get(info.name) ?? null));
      }

      case "services": {
        const key = `${info.name}/${service}`;

        if (request.method === "PUT") {
          services.set(key, await body<Service>(request));

          return ndjson({ type: "sprite", name: info.name, ref: `default/${info.name}` });
        }

        const definition = services.get(key);

        if (!definition) return jsonError(404, "not_found");

        return Response.json({
          data: {
            endpoint: definition.endpoint,
            exposure: definition.endpoint?.protocol === "tcp" ? "internal" : "authenticated",
            internal_url: `${definition.endpoint?.protocol}://${service}--${info.name}--default.sprite.internal:${definition.endpoint?.port}`,
            // The live API answers `circuit_open: null` until restarts trip it (2026-12-18).
            runtime: {
              running: definition.process !== null,
              status: "running",
              circuit_open: null,
              last_exit_status: null,
              last_stop_reason: null,
            },
          },
        });
      }

      case "checkpoint": {
        const { id } = await body<{ id: string }>(request);

        if (checkpoints.has(`${info.name}/${id}`))
          return ndjson({ type: "error", code: "checkpoint_already_exists", error: "exists" });

        checkpoints.add(`${info.name}/${id}`);

        return ndjson({ type: "info", data: `  ID: ${id}` }, { type: "complete" });
      }

      case "checkpoints": {
        const key = `${info.name}/${service}`;

        if (request.method === "DELETE") {
          if (!checkpoints.delete(key)) return jsonError(404, "not_found");

          return new Response(null, { status: 204 });
        }

        // As Sprites answered on 2026-12-16: listing a suspended Sprite's checkpoints fails.
        if (info.status === "suspended") return jsonError(500, "internal_error");

        return Response.json(
          [...checkpoints].flatMap((each, index) =>
            each.startsWith(`${info.name}/`)
              ? [
                  {
                    id: each.slice(info.name.length + 1),
                    create_time: new Date(index * 1000).toISOString(),
                    comment: null,
                  },
                ]
              : [],
          ),
        );
      }

      case "fork": {
        const fork = await body<{ id: string; new_sprite_name: string }>(request);

        // Sprites answers a missing checkpoint before streaming: HTTP 404, not an NDJSON error.
        if (!checkpoints.has(`${info.name}/${fork.id}`))
          return jsonError(404, "checkpoint_not_found");

        const forked = {
          id: `api-${fork.new_sprite_name}`,
          name: fork.new_sprite_name,
          status: "running",
          labels: [...info.labels],
        };

        sprites.set(forked.name, forked);
        created++;

        return ndjson(
          { type: "info", data: "forking" },
          { type: "fork", sprite_name: forked.name, sprite: forked },
        );
      }

      default:
        return new Response("not found", { status: 404 });
    }
  };

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());

    return route(request);
  };

  return { fetch, requests };
}
