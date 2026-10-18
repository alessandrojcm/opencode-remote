import { Health } from "@remote-opencode/contracts";
import { Effect, Schema } from "effect";
import { createLocalJWKSet, jwtVerify } from "jose";

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;

    if (path === "/api/healthz") {
      if (!env.LOCAL_JWT_JWKS || !env.LOCAL_JWT_ISSUER || !env.LOCAL_JWT_AUDIENCE)
        return new Response("Local JWT probe is not configured", { status: 503 });

      try {
        await jwtVerify(
          request.headers.get("Cf-Access-Jwt-Assertion") ?? "",
          createLocalJWKSet(JSON.parse(env.LOCAL_JWT_JWKS)),
          { issuer: env.LOCAL_JWT_ISSUER, audience: env.LOCAL_JWT_AUDIENCE, algorithms: ["EdDSA"] },
        );
      } catch {
        return new Response("Unauthorized", { status: 401 });
      }

      return Effect.runPromise(
        Effect.sync(() =>
          Response.json(Schema.decodeUnknownSync(Health)({ service: "worker", status: "ok" })),
        ),
      );
    }

    // No product API is exposed until ticket 33 implements the Access gateway.
    if (["/api/", "/auth/", "/oauth/"].some((prefix) => path.startsWith(prefix)))
      return new Response("Not found", { status: 404 });

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
