// Spike: relay the OpenCode mobile app to the dogfood Brain.
//
// App ─(Cloudflare One device session → Access)─▶ this Worker ─(Sprite bearer)─▶ Sprite URL ─▶ Brain
//
// Access sits in front of the hostname and only admits the enrolled device. This Worker then
// re-checks the Access assertion, checks the OpenCode credential the app sends as Basic auth,
// and forwards everything to the private Sprite URL with the Sprite token. The OpenCode
// credential moves to OpenCode's `auth_token` query parameter, because Fly's proxy owns the
// `Authorization` header. A request to the Sprite URL wakes a paused Brain.
//
// Spike code: no route allowlist, no Effect, no tests beyond the README's checks.

interface Env {
  BRAIN_ORIGIN: string;
  BRAIN_SPRITE_TOKEN: string;
  BRAIN_PASSWORD: string;
  ACCESS_TEAM_DOMAIN: string; // e.g. https://team.cloudflareaccess.com
  ACCESS_AUDIENCE: string;
}

const noStore = { "Cache-Control": "no-store" };

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { ...noStore, "Content-Type": "text/plain" } });

// ── Access assertion (RS256, team certs) ────────────────────────────────────────────────────

type Jwk = JsonWebKey & { kid?: string };
let certs: { keys: Jwk[]; fetched: number } | undefined;

const base64urlBytes = (value: string) => {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));

  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

const base64urlJson = (value: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(base64urlBytes(value)));

async function accessKeys(team: string, refresh: boolean): Promise<Jwk[]> {
  if (!refresh && certs && Date.now() - certs.fetched < 3_600_000) return certs.keys;
  const response = await fetch(`${team}/cdn-cgi/access/certs`);

  if (!response.ok) throw new Error("Access certs unavailable");
  const body = (await response.json()) as { keys: Jwk[] };
  certs = { keys: body.keys, fetched: Date.now() };

  return body.keys;
}

async function verifyAccess(env: Env, assertion: string | null): Promise<string | undefined> {
  if (!assertion) return undefined;
  const parts = assertion.split(".");

  if (parts.length !== 3) return undefined;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = base64urlJson(headerPart);

  if (header.alg !== "RS256" || typeof header.kid !== "string") return undefined;
  const team = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, "");

  let jwk = (await accessKeys(team, false)).find((key) => key.kid === header.kid);
  jwk ??= (await accessKeys(team, true)).find((key) => key.kid === header.kid);

  if (!jwk) return undefined;

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64urlBytes(signaturePart),
    new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );

  if (!valid) return undefined;
  const payload = base64urlJson(payloadPart);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];

  if (
    payload.iss !== team ||
    !audiences.includes(env.ACCESS_AUDIENCE) ||
    typeof payload.exp !== "number" ||
    payload.exp * 1000 <= Date.now()
  )
    return undefined;

  return typeof payload.email === "string" ? payload.email : "(no email)";
}

// ── OpenCode credential (password, or a pairing session token) ──────────────────────────────

const encoder = new TextEncoder();

async function hmac(key: BufferSource, data: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  return crypto.subtle.sign("HMAC", imported, encoder.encode(data));
}

const toBase64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

function equal(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);

  if (left.length !== right.length) return false;
  let diff = 0;

  for (let index = 0; index < left.length; index++) diff |= left[index]! ^ right[index]!;

  return diff === 0;
}

/** Mirrors `ServerAuth.verifySession` in @opencode/server: `<expiry>.<HMAC(HMAC(pw, v1), expiry)>`. */
export async function verifySession(token: string, password: string): Promise<boolean> {
  const parts = token.split(".");

  if (parts.length !== 2) return false;
  const expires = Number(parts[0]);

  if (!Number.isSafeInteger(expires) || expires * 1000 <= Date.now()) return false;
  const key = await hmac(encoder.encode(password), "opencode-session-v1");

  return equal(toBase64url(await hmac(key, parts[0]!)), parts[1]!);
}

/** The OpenCode secret from `Basic opencode:<secret>`, when it is the password or a valid session. */
async function openCodeCredential(request: Request, password: string) {
  const match = /^Basic\s+(.+)$/i.exec(request.headers.get("Authorization") ?? "");

  if (!match) return undefined;
  let decoded: string;

  try {
    decoded = atob(match[1]!);
  } catch {
    return undefined;
  }

  const separator = decoded.indexOf(":");

  if (separator === -1 || decoded.slice(0, separator) !== "opencode") return undefined;
  const secret = decoded.slice(separator + 1);

  return equal(secret, password) || (await verifySession(secret, password)) ? secret : undefined;
}

// ── Relay ───────────────────────────────────────────────────────────────────────────────────

/** Requests that legitimately carry no OpenCode credential; OpenCode validates their code/ticket. */
function credentialFree(request: Request, url: URL): boolean {
  if (request.method === "OPTIONS") return true;

  if (request.method === "GET" && /^\/auth\/connect\/[A-Za-z0-9_-]+$/.test(url.pathname))
    return true;

  return (
    request.headers.get("Upgrade")?.toLowerCase() === "websocket" && url.searchParams.has("ticket")
  );
}

const DROPPED_HEADERS = new Set([
  "authorization",
  "cookie",
  "host",
  "cf-access-jwt-assertion",
  "cf-access-authenticated-user-email",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "cf-worker",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-real-ip",
]);

async function relay(request: Request, env: Env, url: URL, secret: string | undefined) {
  const target = new URL(url.pathname + url.search, env.BRAIN_ORIGIN);
  target.searchParams.delete("auth_token");

  if (secret) target.searchParams.set("auth_token", btoa(`opencode:${secret}`));
  const headers = new Headers();

  for (const [name, value] of request.headers)
    if (!DROPPED_HEADERS.has(name.toLowerCase())) headers.set(name, value);

  headers.set("Authorization", `Bearer ${env.BRAIN_SPRITE_TOKEN}`);

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
    redirect: "manual",
  });

  if (upstream.status === 101) return upstream;
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete("Set-Cookie");
  responseHeaders.set("Cache-Control", "no-store");

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const started = Date.now();
    // Never log the query: it can carry pairing codes and PTY tickets.
    const label = `${request.method} ${url.pathname}`;

    if (!env.BRAIN_ORIGIN || !env.BRAIN_SPRITE_TOKEN || !env.BRAIN_PASSWORD)
      return text(503, "Relay unconfigured");

    let email: string | undefined;

    try {
      email = await verifyAccess(env, request.headers.get("Cf-Access-Jwt-Assertion"));
    } catch {
      return text(503, "Authentication unavailable");
    }

    if (!email) {
      console.log(JSON.stringify({ request: label, outcome: "access-rejected" }));

      return text(401, "Unauthorized");
    }

    const secret = await openCodeCredential(request, env.BRAIN_PASSWORD);

    if (!secret && !credentialFree(request, url)) {
      console.log(JSON.stringify({ request: label, outcome: "opencode-rejected" }));

      return new Response(
        JSON.stringify({ _tag: "UnauthorizedError", message: "Authentication required" }),
        { status: 401, headers: { ...noStore, "Content-Type": "application/json" } },
      );
    }

    try {
      const response = await relay(request, env, url, secret);
      console.log(
        JSON.stringify({ request: label, status: response.status, ms: Date.now() - started }),
      );

      return response;
    } catch {
      console.log(JSON.stringify({ request: label, outcome: "upstream-failed" }));

      return text(502, "Brain unavailable");
    }
  },
} satisfies ExportedHandler<Env>;
