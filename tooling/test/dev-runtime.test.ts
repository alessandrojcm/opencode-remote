import { Response as MiniflareResponse } from "miniflare";
import { expect, it } from "vite-plus/test";
import { signLocalJwt } from "../local-auth.ts";
import { frontendEnvironment, safeEnvironment, startLocalGateway } from "../dev-runtime.ts";

it("runs the compiled gateway with local JWT verification and project scope in workerd", async () => {
  const outbound: { url: string; authorization: string | null; body: string }[] = [];

  const gateway = await startLocalGateway({
    credentials: {
      origin: "https://brain-fixture.sprites.app",
      spriteToken: "fixture-sprite-token",
      password: "fixture-brain-password",
    },
    outboundService: async (request) => {
      const body = request.body ? await request.text() : "";
      outbound.push({
        url: request.url,
        authorization: request.headers.get("Authorization"),
        body,
      });

      if (new URL(request.url).pathname.startsWith("/api/rpc/"))
        return MiniflareResponse.json({ output: { allowed: true } });

      return MiniflareResponse.json([]);
    },
  });

  try {
    const unauthorized = await gateway.miniflare.dispatchFetch(
      `${gateway.origin}/api/oc/api/session`,
    );

    expect(unauthorized.status, await unauthorized.clone().text()).toBe(401);
    expect(outbound).toHaveLength(0);

    const token = await signLocalJwt();

    const health = await gateway.miniflare.dispatchFetch(`${gateway.origin}/api/healthz`, {
      headers: { "Cf-Access-Jwt-Assertion": token },
    });

    expect(health.status).toBe(200);

    const missingScope = await gateway.miniflare.dispatchFetch(
      `${gateway.origin}/api/oc/api/session`,
      { headers: { "Cf-Access-Jwt-Assertion": token } },
    );

    expect(missingScope.status).toBe(403);
    expect(outbound).toHaveLength(0);

    const directory = "/projects/local-dev";
    const query = new URLSearchParams({ "location[directory]": directory });

    const scoped = await gateway.miniflare.dispatchFetch(
      `${gateway.origin}/api/oc/api/session?${query}`,
      { headers: { "Cf-Access-Jwt-Assertion": token } },
    );

    expect(scoped.status, `${await scoped.clone().text()} ${JSON.stringify(outbound)}`).toBe(200);
    expect(await scoped.json()).toEqual([]);
    expect(outbound).toHaveLength(2);

    const authorization = outbound.find(({ url }) => new URL(url).pathname.startsWith("/api/rpc/"));
    const sessionList = outbound.find(({ url }) => new URL(url).pathname === "/api/session");

    if (!authorization || !sessionList)
      throw new Error("Expected authorization and session requests");

    expect(authorization.authorization).toBe("Bearer fixture-sprite-token");
    expect(JSON.parse(authorization.body)).toMatchObject({ input: { directory } });
    expect(sessionList.authorization).toBe("Bearer fixture-sprite-token");
    expect(new URL(sessionList.url).searchParams.get("directory")).toBe(directory);
  } finally {
    await gateway.dispose();
  }
});

it("keeps gateway credentials out of the Vite child environment", () => {
  const environment = frontendEnvironment(
    {
      PATH: "/usr/bin",
      BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
      BRAIN_SPRITE_TOKEN: "sprite-secret",
      BRAIN_PASSWORD: "brain-secret",
      SPRITE_TOKEN: "outer-secret",
      CLOUDFLARE_API_TOKEN: "cloudflare-secret",
      AWS_ACCESS_KEY_ID: "aws-secret",
      FNOX_AGE_KEY: "age-secret",
      DATABASE_URL: "postgres://user:password@localhost/db",
      SAFE_FLAG: "kept",
      PWA_DEV_GATEWAY_URL: "https://old.invalid",
    },
    "http://127.0.0.1:41789",
  );

  expect(environment).toEqual({
    PATH: "/usr/bin",
    SAFE_FLAG: "kept",
    PWA_DEV_GATEWAY_URL: "http://127.0.0.1:41789",
  });

  expect(
    safeEnvironment({
      BRAIN_ORIGIN: "https://brain-fixture.sprites.app",
      BRAIN_SPRITE_TOKEN: "sprite-secret",
      BRAIN_PASSWORD: "brain-secret",
      SPRITE_TOKEN: "outer-secret",
      AWS_ACCESS_KEY_ID: "aws-secret",
      FNOX_AGE_KEY: "age-secret",
      KEEP: "safe",
    }),
  ).toEqual({ KEEP: "safe" });
});
